import crypto from "crypto";
import prisma from "../config/prisma.js";
import { getPusher, isPusherConfigured } from "../config/pusher.js";

/**
 * Constant-time comparison of two hex signature strings.
 * Returns false on length mismatch without leaking timing information.
 */
const signaturesMatch = (expectedHex, providedHex) => {
  if (typeof providedHex !== "string" || providedHex.length === 0) return false;
  const expected = Buffer.from(expectedHex, "utf8");
  const provided = Buffer.from(providedHex, "utf8");
  if (expected.length !== provided.length) return false;
  return crypto.timingSafeEqual(expected, provided);
};

export const handlePusherWebhook = async (req, res) => {
  const webhookSignature = req.headers["x-pusher-signature"];
  const webhookKey = req.headers["x-pusher-key"];
  const bodyBuffer = req.body;
  const bodyString = bodyBuffer.toString();

  // Reject webhooks signed for a different Pusher app key
  if (webhookKey !== process.env.PUSHER_KEY) {
    return res.status(401).json({ message: "Invalid webhook key" });
  }

  // Verify signature (constant-time)
  const expectedSignature = crypto
    .createHmac("sha256", process.env.PUSHER_SECRET)
    .update(bodyString)
    .digest("hex");

  if (!signaturesMatch(expectedSignature, webhookSignature)) {
    return res.status(401).json({ message: "Invalid webhook signature" });
  }

  try {
    const payload = JSON.parse(bodyString);
    const events = payload.events || [];

    for (const event of events) {
      if (event.name === "channel_occupied" || event.name === "channel_vacated") {
        const channelName = event.channel;
        
        // Channel format: private-user-<userId>
        if (channelName.startsWith("private-user-")) {
          const userId = channelName.replace("private-user-", "");
          
          if (event.name === "channel_occupied") {
            await prisma.user.update({
              where: { id: userId },
              data: { isOnline: true },
            }).catch(() => {});
          } else if (event.name === "channel_vacated") {
            await prisma.user.update({
              where: { id: userId },
              data: { isOnline: false, lastSeenAt: new Date() },
            }).catch(() => {});
          }
        }
      }
    }

    res.status(200).json({ message: "Webhook processed successfully" });
  } catch (error) {
    console.error("Pusher webhook error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
};

const SOCKET_ID_PATTERN = /^\d+\.\d+$/;

/**
 * POST /api/pusher/auth — lets a signed-in user subscribe to their own private
 * channel, and no other. Body: { socket_id, channel_name }, as pusher-js sends it.
 */
export const authorizePusherChannel = (req, res) => {
  const { socket_id: socketId, channel_name: channelName } = req.body ?? {};

  if (!SOCKET_ID_PATTERN.test(String(socketId ?? ""))) {
    return res.status(400).json({ message: "A valid socket_id is required" });
  }
  if (channelName !== `private-user-${req.user.id}`) {
    return res.status(403).json({ message: "You can only listen to your own channel" });
  }
  if (!isPusherConfigured()) {
    return res.status(503).json({ message: "Realtime updates are not available" });
  }

  return res.status(200).json(getPusher().authorizeChannel(socketId, channelName));
};
