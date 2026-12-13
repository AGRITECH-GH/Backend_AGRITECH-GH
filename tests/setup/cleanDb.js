import { prisma } from "./testSetup.js";

// Delete all rows in reverse-dependency order so FK constraints don't block.
export async function cleanDb() {
  await prisma.$transaction([
    prisma.refund.deleteMany(),
    prisma.agentPayout.deleteMany(),
    prisma.agentCommission.deleteMany(),
    prisma.payment.deleteMany(),
    prisma.review.deleteMany(),
    prisma.disputeAuditLog.deleteMany(),
    prisma.dispute.deleteMany(),
    prisma.orderItem.deleteMany(),
    prisma.order.deleteMany(),
    prisma.cartItem.deleteMany(),
    prisma.cart.deleteMany(),
    prisma.negotiationOffer.deleteMany(),
    prisma.messageAttachment.deleteMany(),
    prisma.message.deleteMany(),
    prisma.conversation.deleteMany(),
    prisma.notification.deleteMany(),
    prisma.barterImage.deleteMany(),
    prisma.barterRequest.deleteMany(),
    prisma.listingImage.deleteMany(),
    prisma.listingModeration.deleteMany(),
    prisma.inventorySnapshot.deleteMany(),
    prisma.listing.deleteMany(),
    prisma.agentRequest.deleteMany(),
    prisma.fieldAgent.deleteMany(),
    prisma.productionRecord.deleteMany(),
    prisma.farm.deleteMany(),
    prisma.category.deleteMany(),
    prisma.user.deleteMany(),
  ]);
}
