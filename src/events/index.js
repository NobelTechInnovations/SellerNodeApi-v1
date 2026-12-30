import { supportHandlers } from '../services/support/supportChat.js';
import { TOPICS, EVENTS } from '@oykloom/events';
import { bus } from './bus.js';
import { askForCatalog, startCatalogPublisher } from './catalogPublisher.js';
import { createSellerOrder, applyDeliveryEvent, storeBehaviorEvent, forgetBehaviorEvents, applyBuyerCancel, applyReturnRequest } from './orderEvents.js';
import { recordImpressions, recordClick } from '../services/ads/adsService.js';
import { recordOutsideAds } from '../services/ads/outsideAds.js';
import { applyReturnPickup, applyReturnCancelled } from '../services/orders/returns.js';
import { storeBuyerAccount } from './customerEvents.js';
import { storeComplaint, storeComplaintMessage } from './complaintEvents.js';
import { storeReview, storeReviewHold } from './reviewEvents.js';
import { storeQuickSale } from './quickEvents.js';
import { storeRefund } from './refundEvents.js';
import { noteRefund, noteRefused } from '../services/support/ticketRefunds.js';
import { storeStaffAction } from './staffEvents.js';

let catalogPublisher = null;

/** Starts everything event-related. Never throws: if Kafka is down the HTTP API still works. */
export function startEvents() {
    bus.start();

    if (String(process.env.CATALOG_CDC_ENABLED ?? 'true').toLowerCase() !== 'false') {
        catalogPublisher = startCatalogPublisher();
    }

    bus.subscribe({
        group: 'orders',
        topics: [TOPICS.ORDERS],
        handlers: {
            [EVENTS.ORDER_PLACED]: createSellerOrder,
            [EVENTS.DELIVERY_JOB_CREATED]: applyDeliveryEvent,
            [EVENTS.DELIVERY_ASSIGNED]: applyDeliveryEvent,
            [EVENTS.DELIVERY_PICKED_UP]: applyDeliveryEvent,
            [EVENTS.DELIVERY_DELIVERED]: applyDeliveryEvent,
            [EVENTS.DELIVERY_FAILED]: applyDeliveryEvent,
            [EVENTS.DELIVERY_UNASSIGNED]: applyDeliveryEvent, // the driver gave it back: a new one is found
            [EVENTS.DELIVERY_RETURNED]: applyDeliveryEvent,   // back at the store (its return code): stock on sale again
            [EVENTS.ORDER_BUYER_CANCELLED]: applyBuyerCancel,
            [EVENTS.RETURN_REQUESTED]: applyReturnRequest,
            [EVENTS.RETURN_CANCELLED]: applyReturnCancelled, // the buyer keeps it
            [EVENTS.RETURN_PICKUP_UPDATED]: applyReturnPickup, // the driver collecting it
            [EVENTS.REFUND_UPDATED]: async (event) => { await storeRefund(event); await noteRefund(event); }, // and into the order's ticket
            [EVENTS.REFUND_REFUSED]: noteRefused,
        },
    });

    bus.subscribe({
        group: 'analytics',
        topics: [TOPICS.BEHAVIOR],
        handlers: { [EVENTS.BEHAVIOR_TRACKED]: storeBehaviorEvent, [EVENTS.BEHAVIOR_FORGOTTEN]: forgetBehaviorEvents },
    });

    // Sponsored listings: buyer-service reports what it showed and what was
    // clicked; this service charges the clicks (see services/ads/adsService.js).
    bus.subscribe({
        group: 'ads',
        topics: [TOPICS.ADS],
        handlers: {
            [EVENTS.AD_IMPRESSIONS]: recordImpressions,
            [EVENTS.AD_CLICKED]: recordClick,
            [EVENTS.OUTSIDE_AD_SEEN]: recordOutsideAds, // ads of outside companies (Admin ▸ Outside ads)
        },
    });

    // Buyer accounts for the admin panel's Buyers page.
    bus.subscribe({
        group: 'customers',
        topics: [TOPICS.CUSTOMERS],
        handlers: { [EVENTS.CUSTOMER_UPSERTED]: storeBuyerAccount },
    });

    // Buyer complaints → Admin ▸ Complaints.
    bus.subscribe({
        group: 'support',
        topics: [TOPICS.SUPPORT],
        // and support chats: from every app into the staff inbox, staff answers back to the seller panel's chats
        handlers: { [EVENTS.COMPLAINT_FILED]: storeComplaint, [EVENTS.COMPLAINT_MESSAGE]: storeComplaintMessage, ...supportHandlers },
    });

    // Product reviews → Admin ▸ Reviews and the seller's Reviews page.
    bus.subscribe({
        group: 'reviews',
        topics: [TOPICS.REVIEWS],
        handlers: {
            [EVENTS.REVIEW_SAVED]: storeReview,
            [EVENTS.REVIEW_HOLD_CHANGED]: storeReviewHold,
        },
    });

    // Quick Order: it asks for the catalog once, and tells what small shops sold (their payouts are made here).
    bus.subscribe({ group: 'quick', topics: [TOPICS.QUICK], handlers: { [EVENTS.CATALOG_WANTED]: askForCatalog, [EVENTS.QUICK_SALE]: storeQuickSale } });

    // What staff changed, in every service → Admin ▸ Staff ▸ What staff did.
    bus.subscribe({ group: 'staff', topics: [TOPICS.STAFF], handlers: { [EVENTS.STAFF_ACTED]: storeStaffAction } });
}

export async function eventsStatus() {
    return { ...(await bus.status()), catalogPublisher: catalogPublisher?.status() ?? 'disabled' };
}

export async function stopEvents() {
    await Promise.allSettled([catalogPublisher?.stop(), bus.stop()]);
}
