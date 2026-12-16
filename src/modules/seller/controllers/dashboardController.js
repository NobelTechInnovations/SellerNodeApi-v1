import Order from '../../../models/orders/order.js';
import OrderProduct from '../../../models/orders/orderProduct.js';
import SellerPayment from '../../../models/earn/sellerPayment.js';
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import ProductDescription from '../../../models/products/productDescription.js';
import Product from '../../../models/products/product.js';
import ProductMeta from '../../../models/products/productMeta.js';
import ProductSellerSKU from '../../../models/products/productSellerSku.js';
import UserEvent from '../../../models/events/userEvent.js';
import '../../../models/customers/customer.js'; // registers OrderCustomer for populate()
import { shortName } from '../../../services/orders/buyerDetails.js'; // exports carry no buyer contact details

// Open = accepted or waiting, not yet with the buyer (same-day: includes waiting for and meeting a driver).
const OPEN_STATUSES = ['pending', 'payment_received', 'confirmed', 'processing', 'ready_to_ship', 'ready_to_pickup', 'driver_accepted'];
const RETURN_STATUSES = ['return_requested', 'return_in_process', 'returned', 'rto_return'];
const CLOSED_STATUSES = ['rejected', 'cancelled', 'failed'];
// Item value of an order: what the products sold for, without delivery or platform fees.
const itemValue = (order) => order.sub_total_amount || order.total_amount || 0;

/**
 * GET /v1/seller/dashboard/performance
 * The last 30 days from the seller's own orders: how many came in, how many
 * reached the buyer, and the return and cancellation rates. (Replaces the
 * made-up "performance score" the profile page used to show.)
 */
export const getPerformance = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const end = new Date();
    const start = new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000);
    const lineIds = await OrderProduct.find({ sellerId, createdAt: { $gte: start, $lte: end } }).distinct('_id');
    const orders = await Order.find(
      { $or: [{ seller_id: sellerId }, { orderProduct: { $in: lineIds } }], createdAt: { $gte: start, $lte: end } },
      { status: 1 },
    ).lean();

    const count = (statuses) => orders.filter((o) => statuses.includes(o.status)).length;
    const delivered = count(['delivered']);
    const returned = count(RETURN_STATUSES);
    const cancelled = count(CLOSED_STATUSES);
    const finished = delivered + returned + cancelled;
    const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

    return res.status(200).json({
      success: true,
      data: {
        period_days: 30,
        orders: orders.length,
        delivered,
        returned,
        cancelled,
        in_progress: orders.length - finished,
        // share of finished orders that reached the buyer and stayed with them
        fulfilment_rate: pct(delivered, finished),
        return_rate: pct(returned, delivered + returned),
        cancellation_rate: pct(cancelled, orders.length),
      },
    });
  } catch (error) {
    console.error('getPerformance:', error);
    return res.status(500).json({ success: false, message: 'Could not load your order performance', error: error.message });
  }
};

/**
 * Get dashboard statistics for a seller
 * @route GET /seller/accounts/dashboard
 */
export const getDashboardStats = async (req, res) => {
  try {
    const sellerId = req.user._id;
    
    // Get date range from query params or use default (last 30 days)
    const endDate = new Date();
    const startDate = req.query.startDate
      ? new Date(req.query.startDate)
      : new Date(endDate.getTime() - 30 * 24 * 60 * 60 * 1000);
    // Chart buckets: one point per day (default), ISO week or month.
    const period = ['daily', 'weekly', 'monthly'].includes(req.query.period) ? req.query.period : 'daily';
    
    // This seller's orders placed in the window. Older orders carry no seller_id, only a
    // link to their first item line, so those are found through the seller's lines.
    const lineIds = await OrderProduct.find({ sellerId, createdAt: { $gte: startDate, $lte: endDate } }).distinct('_id');
    const orders = await Order.find({
      $or: [{ seller_id: sellerId }, { orderProduct: { $in: lineIds } }],
      createdAt: { $gte: startDate, $lte: endDate },
    });

    // Calculate order statistics. "Pending" = open and not yet handed over, which for
    // same-day orders includes waiting for a driver (ready_to_pickup) and a driver on the
    // way to the store (driver_accepted).
    const pendingOrders = orders.filter((order) => OPEN_STATUSES.includes(order.status)).length;
    const newOrders = orders.filter((order) => ['pending', 'payment_received', 'cod_confirmed'].includes(order.status)).length;
    const shippedOrders = orders.filter((order) => ['shipped', 'out_for_delivery'].includes(order.status)).length;
    const returnOrders = orders.filter((order) => RETURN_STATUSES.includes(order.status)).length;
    const totalOrders = orders.length;

    // Revenue = item value of the delivered orders (what the seller sold, before fees);
    // shipping = what buyers paid for delivery on orders that were not closed.
    let totalRevenue = 0;
    let totalShippingCharges = 0;
    orders.forEach((order) => {
      if (order.status === 'delivered') totalRevenue += itemValue(order);
      if (!CLOSED_STATUSES.includes(order.status)) totalShippingCharges += order.shipping || 0;
    });

    // Prepare chart data by organizing orders by date
    const chartData = prepareChartData(orders, startDate, endDate, period);
    
    // Prepare response data
    const dashboardData = {
      pendingOrders,
      newOrders,
      totalOrders,
      shippedOrders,
      returnOrders,
      totalRevenue,
      totalShippingCharges,
      dateRange: {
        startDate,
        endDate
      },
      chartData
    };
    
    return res.status(200).json({
      success: true,
      data: dashboardData
    });
    
  } catch (error) {
    console.error('Error in getDashboardStats:', error);
    return res.status(500).json({
      success: false,
      error: error.message || 'An error occurred while fetching dashboard data'
    });
  }
};

/**
 * Get detailed dashboard statistics for a seller
 * @route GET /seller/accounts/dashboard/details
 */
export const getDashboardDetails = async (req, res) => {
  try {
    const sellerId = req.user._id;
    
    // Get time period from query (daily, weekly, monthly)
    const period = req.query.period || 'daily';
    
    // Calculate date range based on period
    const endDate = new Date();
    let startDate;
    
    switch (period) {
      case 'weekly':
        startDate = new Date(endDate.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
      case 'monthly':
        startDate = new Date(endDate.getTime() - 30 * 24 * 60 * 60 * 1000);
        break;
      case 'daily':
      default:
        startDate = new Date(endDate.getTime() - 24 * 60 * 60 * 1000);
        break;
    }
    
    const lineIds = await OrderProduct.find({ sellerId, createdAt: { $gte: startDate, $lte: endDate } }).distinct('_id');
    const orders = await Order.find({
      $or: [{ seller_id: sellerId }, { orderProduct: { $in: lineIds } }],
      createdAt: { $gte: startDate, $lte: endDate },
    });

    // Live listings with stock, and how often shoppers opened this seller's products.
    const ownProductIds = await ProductSellerSKU.find({ seller_id: sellerId }).distinct('product_id');
    const liveIds = await Product.find({ product_id: { $in: ownProductIds }, status: 'published', deleted_at: null }).distinct('product_id');
    const inStockListings = await ProductMeta.countDocuments({ product_id: { $in: liveIds }, $or: [{ stock: { $gt: 0 } }, { has_variations: true }] });
    const views = await UserEvent.countDocuments({ seller_id: String(sellerId), event_type: 'view_product', created_at: { $gte: startDate, $lte: endDate } });

    // Calculate outstanding payments
    const outstandingPayments = await SellerPayment.aggregate([
      {
        $match: {
          seller_id: new mongoose.Types.ObjectId(sellerId),
          payout_status: { $in: ['pending', 'processing'] }
        }
      },
      {
        $group: {
          _id: null,
          total: { $sum: '$net_amount' }
        }
      }
    ]);
    
    const totalOutstandingPayment = outstandingPayments.length > 0 ? outstandingPayments[0].total : 0;
    
    // Prepare chart data based on period
    const chartData = prepareChartData(orders, startDate, endDate, period);
    
    // Prepare detailed response
    const detailedData = {
      views,
      ordersCount: orders.length,
      inStockListings,
      outstandingPayment: totalOutstandingPayment,
      period,
      dateRange: {
        startDate,
        endDate
      },
      chartData
    };
    
    return res.status(200).json({
      success: true,
      data: detailedData
    });
    
  } catch (error) {
    console.error('Error in getDashboardDetails:', error);
    return res.status(500).json({
      success: false,
      error: error.message || 'An error occurred while fetching dashboard details'
    });
  }
};

/**
 * Helper function to prepare chart data organized by date
 * @param {Array} orders - Array of orders
 * @param {Date} startDate - Start date for the chart
 * @param {Date} endDate - End date for the chart
 * @param {String} period - Period (daily, weekly, monthly)
 * @returns {Object} Organized data for charts
 */
const prepareChartData = (orders, startDate, endDate, period = 'daily') => {
  // Initialize the date buckets based on period
  const dateBuckets = {};
  const dateFormat = {};
  
  // Clone dates to avoid modifying the original
  const currentDate = new Date(startDate);
  const lastDate = new Date(endDate);
  
  // Format for keys based on period
  switch (period) {
    case 'weekly':
      // For weekly, we group by week number in the year
      while (currentDate <= lastDate) {
        const weekKey = getWeekNumber(currentDate);
        const formattedDate = `Week ${weekKey}`;
        dateFormat[weekKey] = formattedDate;
        
        if (!dateBuckets[weekKey]) {
          dateBuckets[weekKey] = {
            label: formattedDate,
            orderCount: 0,
            orderValue: 0,
            revenue: 0,
            returns: 0,
            shipping: 0
          };
        }
        
        // Move to next day
        currentDate.setDate(currentDate.getDate() + 1);
      }
      break;
      
    case 'monthly':
      // For monthly, we group by month
      while (currentDate <= lastDate) {
        const monthKey = `${currentDate.getFullYear()}-${currentDate.getMonth() + 1}`;
        const formattedDate = `${currentDate.toLocaleString('default', { month: 'short' })} ${currentDate.getFullYear()}`;
        dateFormat[monthKey] = formattedDate;
        
        if (!dateBuckets[monthKey]) {
          dateBuckets[monthKey] = {
            label: formattedDate,
            orderCount: 0,
            orderValue: 0,
            revenue: 0,
            returns: 0,
            shipping: 0
          };
        }
        
        // Move to next day
        currentDate.setDate(currentDate.getDate() + 1);
      }
      break;
      
    case 'daily':
    default:
      // For daily, we group by day
      while (currentDate <= lastDate) {
        const dateKey = formatDate(currentDate);
        const formattedDate = currentDate.toLocaleDateString('en-US', { 
          month: 'short', 
          day: 'numeric' 
        });
        dateFormat[dateKey] = formattedDate;
        
        if (!dateBuckets[dateKey]) {
          dateBuckets[dateKey] = {
            label: formattedDate,
            orderCount: 0,
            orderValue: 0,
            revenue: 0,
            returns: 0,
            shipping: 0
          };
        }
        
        // Move to next day
        currentDate.setDate(currentDate.getDate() + 1);
      }
      break;
  }
  
  // Process orders
  orders.forEach(order => {
    let dateKey;
    const orderDate = order.createdAt || new Date();
    
    switch (period) {
      case 'weekly':
        dateKey = getWeekNumber(orderDate);
        break;
      case 'monthly':
        dateKey = `${orderDate.getFullYear()}-${orderDate.getMonth() + 1}`;
        break;
      case 'daily':
      default:
        dateKey = formatDate(orderDate);
        break;
    }
    
    // Skip if date is outside our range
    if (!dateBuckets[dateKey]) return;
    
    // Same rules as the totals: revenue = delivered item value, shipping on open orders.
    dateBuckets[dateKey].orderCount++;
    dateBuckets[dateKey].orderValue += itemValue(order);
    if (order.status === 'delivered') dateBuckets[dateKey].revenue += itemValue(order);
    if (RETURN_STATUSES.includes(order.status)) dateBuckets[dateKey].returns++;
    if (!CLOSED_STATUSES.includes(order.status)) dateBuckets[dateKey].shipping += order.shipping || 0;
  });
  
  // Convert to array format for easier consumption by charts
  const chartDataArray = Object.values(dateBuckets);
  
  // Return organized data with series for different chart types
  return {
    // Array of labels (dates) for the X-axis
    labels: chartDataArray.map(item => item.label),
    
    // Different data series for various chart needs
    series: {
      orderCount: chartDataArray.map(item => item.orderCount),
      revenue: chartDataArray.map(item => item.revenue),
      returns: chartDataArray.map(item => item.returns),
      shipping: chartDataArray.map(item => item.shipping)
    },
    
    // Raw data for custom chart formatting
    rawData: chartDataArray
  };
};

/**
 * Helper function to format a date as YYYY-MM-DD
 */
const formatDate = (date) => {
  return `${date.getFullYear()}-${(date.getMonth() + 1).toString().padStart(2, '0')}-${date.getDate().toString().padStart(2, '0')}`;
};

/**
 * Helper function to get the week number of a date
 */
const getWeekNumber = (date) => {
  const firstDayOfYear = new Date(date.getFullYear(), 0, 1);
  const pastDaysOfYear = (date - firstDayOfYear) / 86400000;
  return Math.ceil((pastDaysOfYear + firstDayOfYear.getDay() + 1) / 7);
};

/* ───────────────────────────── reports ─────────────────────────────
 * Both reports list one row per item sold, stream straight to the browser
 * (no temp files) and still download when there is nothing to report.
 * Optional ?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD (inclusive); default: all time.
 */


const reportRange = (query) => {
  const from = query.startDate ? new Date(query.startDate) : new Date(0);
  const to = query.endDate ? new Date(query.endDate) : new Date();
  if (query.endDate) to.setHours(23, 59, 59, 999);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return null;
  return { from, to };
};

const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const deliveryLabel = (o) => (o.delivery_type === 'standard' ? 'Standard' : 'Same-day');
const paymentLabel = (o) => (o.extra?.payment?.method === 'cod' ? 'Cash on delivery' : 'Prepaid');
// "ready_to_pickup" → "Ready to pickup": reports are read by people, not code.
const statusLabel = (status) => {
  const text = String(status || '').replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/**
 * The seller's order lines in the range, each with its order and the buyer
 * snapshot. Works for current orders (OrderProduct.order_id) and for orders
 * placed before that link existed (Order.orderProduct → first line).
 */
async function sellerOrderLines(sellerId, { from, to }, statuses) {
  const lines = await OrderProduct.find({ sellerId, createdAt: { $gte: from, $lte: to } })
    .sort({ createdAt: -1 })
    .lean();
  if (lines.length === 0) return [];

  const orderIds = [...new Set(lines.filter((l) => l.order_id).map((l) => String(l.order_id)))];
  const legacyLineIds = lines.filter((l) => !l.order_id).map((l) => l._id);
  const or = [];
  if (orderIds.length) or.push({ _id: { $in: orderIds } });
  if (legacyLineIds.length) or.push({ orderProduct: { $in: legacyLineIds } });
  const filter = { $or: or };
  if (statuses) filter.status = { $in: statuses };
  const orders = await Order.find(filter).populate('orderCustomer').lean();

  const byId = new Map(orders.map((o) => [String(o._id), o]));
  const byFirstLine = new Map(orders.filter((o) => o.orderProduct).map((o) => [String(o.orderProduct), o]));

  // Titles for lines whose snapshot has no name.
  const needTitle = lines
    .filter((l) => !l.product_instance?.name && mongoose.isValidObjectId(l.productId))
    .map((l) => l.productId);
  const titleOf = new Map();
  if (needTitle.length) {
    const descs = await ProductDescription.find({ product: { $in: needTitle } }, { product: 1, title: 1, language: 1 }).lean();
    for (const d of descs) {
      const key = String(d.product);
      if (!titleOf.has(key) || d.language === 'en') titleOf.set(key, d.title);
    }
  }

  const rows = [];
  for (const line of lines) {
    const order = line.order_id ? byId.get(String(line.order_id)) : byFirstLine.get(String(line._id));
    if (!order) continue; // filtered out by status, or an orphan line
    const qty = line.qty || line.product_instance?.qty || 1;
    const unit = line.base_price || line.product_instance?.order_price || 0;
    rows.push({
      order,
      line,
      title: line.product_instance?.name || titleOf.get(String(line.productId)) || 'Product',
      sku: line.sku || line.product_instance?.sku || '',
      qty,
      unit,
      lineTotal: line.total || unit * qty,
    });
  }
  return rows;
}

const fileDate = () => new Date().toISOString().slice(0, 10);

/**
 * Sales report (Excel): one row per item sold.
 * @route GET /v1/seller/dashboard/sales-report
 */
export const getSalesReport = async (req, res) => {
  try {
    const range = reportRange(req.query);
    if (!range) return res.status(400).json({ success: false, error: 'startDate / endDate must be dates (YYYY-MM-DD)' });
    const rows = await sellerOrderLines(req.user._id, range);

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Oykloom';
    const sheet = workbook.addWorksheet('Sales');
    sheet.columns = [
      { header: 'Order number', key: 'orderNumber', width: 18 },
      { header: 'Order date', key: 'orderDate', width: 12 },
      { header: 'Status', key: 'status', width: 16 },
      { header: 'Delivery', key: 'delivery', width: 11 },
      { header: 'Payment', key: 'payment', width: 16 },
      { header: 'Customer', key: 'customer', width: 22 },
      { header: 'PIN code', key: 'pincode', width: 10 },
      { header: 'Product', key: 'product', width: 36 },
      { header: 'SKU', key: 'sku', width: 18 },
      { header: 'Qty', key: 'qty', width: 6 },
      { header: 'Unit price (₹)', key: 'unit', width: 14 },
      { header: 'Item total (₹)', key: 'lineTotal', width: 14 },
    ];
    sheet.getRow(1).font = { bold: true };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEAF2FF' } };
    sheet.views = [{ state: 'frozen', ySplit: 1 }];

    let units = 0;
    let value = 0;
    const counted = new Set();
    for (const r of rows) {
      sheet.addRow({
        orderNumber: r.order.order_number,
        orderDate: day(r.order.createdAt),
        status: statusLabel(r.order.status),
        delivery: deliveryLabel(r.order),
        payment: paymentLabel(r.order),
        customer: shortName(r.order.orderCustomer?.name),
        pincode: r.order.orderCustomer?.pincode || '',
        product: r.title,
        sku: r.sku,
        qty: r.qty,
        unit: r.unit,
        lineTotal: r.lineTotal,
      });
      if (!CLOSED_STATUSES.includes(r.order.status)) {
        units += r.qty;
        value += r.lineTotal;
        counted.add(String(r.order._id));
      }
    }
    ['unit', 'lineTotal'].forEach((k) => { sheet.getColumn(k).numFmt = '#,##0.00'; });

    sheet.addRow([]);
    if (rows.length === 0) {
      sheet.addRow({ orderNumber: 'No orders in this period' });
    } else {
      const total = sheet.addRow({
        orderNumber: `TOTAL (${counted.size} orders, excluding rejected/cancelled)`,
        qty: units,
        lineTotal: value,
      });
      total.font = { bold: true };
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Oykloom_Sales_Report_${fileDate()}.xlsx"`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error('Error generating sales report:', error);
    if (res.headersSent) return res.end();
    return res.status(500).json({ success: false, error: 'Could not create the sales report. Please try again.' });
  }
};

// One CSV cell: quoted, and never read as a formula by Excel.
const csvCell = (v) => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

/**
 * Returns report (CSV): one row per returned item.
 * @route GET /v1/seller/dashboard/returns-report
 */
export const getReturnsReport = async (req, res) => {
  try {
    const range = reportRange(req.query);
    if (!range) return res.status(400).json({ success: false, error: 'startDate / endDate must be dates (YYYY-MM-DD)' });
    const sellerId = req.user._id;
    const rows = await sellerOrderLines(sellerId, range, RETURN_STATUSES);

    // Return shipping charges and dates recorded on seller payouts.
    const returnInfo = new Map();
    if (rows.length) {
      const payments = await SellerPayment.find({ seller_id: sellerId }, { orders: 1 }).lean();
      for (const p of payments) {
        for (const item of p.orders || []) {
          if (item?.is_return && item.order_id) {
            returnInfo.set(String(item.order_id), { shipping: item.return_shipping_charge || 0, date: item.return_date });
          }
        }
      }
    }

    const header = ['Order number', 'Order date', 'Return status', 'Customer', 'Product', 'SKU', 'Qty', 'Item value (₹)', 'Return shipping (₹)', 'Return date'];
    const out = [header.map(csvCell).join(',')];
    let value = 0;
    let shipping = 0;
    const shippingCounted = new Set();
    for (const r of rows) {
      const info = returnInfo.get(String(r.order._id)) || {};
      const orderKey = String(r.order._id);
      const ship = shippingCounted.has(orderKey) ? 0 : (info.shipping || 0); // once per order
      shippingCounted.add(orderKey);
      value += r.lineTotal;
      shipping += ship;
      out.push([
        r.order.order_number,
        day(r.order.createdAt),
        statusLabel(r.order.status),
        shortName(r.order.orderCustomer?.name),
        r.title,
        r.sku,
        r.qty,
        r.lineTotal,
        ship,
        info.date ? day(info.date) : 'In process',
      ].map(csvCell).join(','));
    }
    out.push('');
    out.push(rows.length
      ? ['TOTAL', '', '', '', '', '', '', value, shipping, ''].map(csvCell).join(',')
      : csvCell('No returns in this period'));

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="Oykloom_Returns_Report_${fileDate()}.csv"`);
    return res.send(`﻿${out.join('\r\n')}\r\n`);
  } catch (error) {
    console.error('Error generating returns report:', error);
    return res.status(500).json({ success: false, error: 'Could not create the returns report. Please try again.' });
  }
};
