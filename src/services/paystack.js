import axios from "axios";

const PAYSTACK_URL = "https://api.paystack.co";
// Paystack answers these when no payment was ever started with the reference
const UNKNOWN_REFERENCE_STATUSES = new Set([400, 404]);

const authHeaders = () => ({
  Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
});

/** Opens a Paystack checkout and returns its address. */
export const startTransaction = async (details) => {
  const response = await axios.post(
    `${PAYSTACK_URL}/transaction/initialize`,
    details,
    { headers: { ...authHeaders(), "Content-Type": "application/json" } },
  );
  return response.data.data.authorization_url;
};

/** What Paystack knows about a payment. */
export const fetchTransaction = async (reference) => {
  const response = await axios.get(
    `${PAYSTACK_URL}/transaction/verify/${encodeURIComponent(reference)}`,
    { headers: authHeaders() },
  );
  return response.data.data;
};

/** Whether a failed lookup means "no such payment" rather than "couldn't check". */
export const isUnknownReference = (error) =>
  UNKNOWN_REFERENCE_STATUSES.has(error?.response?.status);
