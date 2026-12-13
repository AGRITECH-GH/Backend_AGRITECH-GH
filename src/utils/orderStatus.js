import { recordCommission } from "../services/agentCommission.js";
import { recordRefundOwed } from "../services/refunds.js";
import { returnStock } from "./listingStock.js";

const ORDER_FLOW = ["PENDING", "CONFIRMED", "DISPATCHED", "DELIVERED"];

/** Where an order item can go from each status. Orders only move forward. */
export const ORDER_TRANSITIONS = {
  PENDING: ["CONFIRMED", "CANCELLED"],
  CONFIRMED: ["DISPATCHED", "CANCELLED"],
  DISPATCHED: ["DELIVERED"],
  DELIVERED: [],
  CANCELLED: [],
};

// An order is only as far along as its least-advanced active item;
// it is CANCELLED only when every item is cancelled.
export const deriveOrderStatus = (items) => {
  const active = items.filter((item) => item.status !== "CANCELLED");
  if (active.length === 0) return "CANCELLED";
  const minIdx = Math.min(...active.map((item) => ORDER_FLOW.indexOf(item.status)));
  return ORDER_FLOW[minIdx];
};

// Recompute and persist Order.status/deliveredAt from its items (call inside a transaction).
export const syncOrderStatus = async (tx, orderId) => {
  const items = await tx.orderItem.findMany({
    where: { orderId },
    select: { status: true },
  });
  const status = deriveOrderStatus(items);
  return tx.order.update({
    where: { id: orderId },
    data: { status, deliveredAt: status === "DELIVERED" ? new Date() : null },
  });
};

/**
 * Moves order items to a status and updates the order to match (call inside a
 * transaction). Cancelled items return their stock and, when paid for, are owed
 * back to the buyer; delivered ones earn commission. An item that changed since
 * it was read is skipped, so nothing is counted twice.
 */
export const moveOrderItems = async (tx, orderId, items, status) => {
  for (const item of items) {
    const { count } = await tx.orderItem.updateMany({
      where: { id: item.id, status: item.status },
      data: { status, deliveredAt: status === "DELIVERED" ? new Date() : null },
    });
    if (count === 0) continue;
    if (status === "CANCELLED") await returnStock(tx, item.listingId, item.quantityOrdered);
    if (status === "DELIVERED") await recordCommission(tx, item.id);
  }
  const order = await syncOrderStatus(tx, orderId);
  if (status === "CANCELLED") await recordRefundOwed(tx, orderId);
  return order;
};
