export const ORDER_FLOW = ["PENDING", "CONFIRMED", "DISPATCHED", "DELIVERED"];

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
