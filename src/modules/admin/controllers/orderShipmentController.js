import Order from '../../../models/orders/order.js';
import DriverOrder from '../../../models/orders/driverOrder.js';
import { changeOrderStatus, requestDelivery } from '../../../events/orderEvents.js';

/**
 * POST /v1/admin/order/:orderId/send-to-driver
 *
 * Puts one specific order on the delivery job queue (Kafka topic
 * oykloom.orders → delivery-service). Replaces the old
 * GET /send-to-driver, which picked a random "ready_to_ship" order, only
 * shipped its first line item, needed Google geocoding, and called a
 * hard-coded production URL.
 *
 * Works even if delivery-service is down: the request is queued and the
 * job is created when it comes back (the order then moves to
 * "ready_to_pickup").
 */
export const sendOrderToDriver = async (req, res) => {
    try {
        const order = await Order.findById(req.params.orderId);
        if (!order) {
            return res.status(404).json({ success: false, message: 'Order not found' });
        }

        // "Send to driver" is the admin saying: use a LOCAL driver, even for a
        // standard (out-of-zone) order. The normal seller "packed" button
        // routes standard orders to global delivery instead.
        if (order.status === 'ready_to_ship' || order.status === 'ready_to_pickup') {
            await requestDelivery(order, { forceLocal: true }); // re-queue (delivery-service ignores duplicates)
        } else {
            const result = await changeOrderStatus(order, 'ready_to_ship', { by: 'admin', forceLocal: true });
            if (!result.ok) {
                return res.status(409).json({ success: false, message: result.error });
            }
        }

        return res.status(202).json({
            success: true,
            message: 'Delivery requested. A driver job is created as soon as the delivery service picks it up.',
            data: { order_number: order.order_number, status: order.status },
        });
    } catch (err) {
        console.error('[admin] send-to-driver failed:', err);
        return res.status(500).json({ success: false, message: 'Failed to request delivery', error: err.message });
    }
};

/** Old endpoint — kept so old clients get a clear answer instead of a 404. */
export const sendOrderToDriverLegacy = (req, res) => res.status(410).json({
    success: false,
    message: 'GET /v1/admin/order/send-to-driver was removed. Use POST /v1/admin/order/:orderId/send-to-driver, or mark the order "ready_to_ship" from the seller panel (that requests a driver automatically).',
});

/**
 * POST /v1/admin/order/driver-accepted — legacy HTTP callback from the old
 * delivery API. delivery-service now reports this through Kafka
 * (delivery.assigned), so this is only for manual admin correction.
 */
export const DriverAcceptedOrder = async (req, res) => {
    try {
        const { order_number, driver_details } = req.body || {};
        if (!order_number) return res.status(400).json({ success: false, message: 'order_number is required' });
        const order = await Order.findOne({ order_number });
        if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
        // Same forward-only rule as every other status change; tells the buyer through Kafka.
        const moved = await changeOrderStatus(order, 'driver_accepted', { by: 'admin', reason: 'set by admin' });
        if (!moved.ok) return res.status(409).json({ success: false, message: moved.error });
        await DriverOrder.create({ order_number, driver_details, status: 'driver_accepted' });
        return res.status(200).json({ success: true, message: 'Order status updated to driver_accepted' });
    } catch (err) {
        console.error(err);
        return res.status(400).json({ success: false, message: 'Failed to update order status' });
    }
};
