/** A date range the caller has to correct. Answered with 400. */
export class InvalidDateRangeError extends Error {}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

const readDate = (value, label) => {
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw new InvalidDateRangeError(`${label} must be an ISO date`);
  }
  return date;
};

/**
 * Reads ?from and ?to as a Prisma date filter, or null when neither is given.
 * Days are UTC, which is Ghana's time, and a plain `to` date includes that day.
 */
export const readDateRange = ({ from, to }) => {
  if (!from && !to) return null;

  const range = {};
  if (from) range.gte = readDate(from, "from");
  if (to) {
    const end = readDate(to, "to");
    range.lt = new Date(end.getTime() + (DATE_ONLY.test(String(to)) ? DAY_MS : 1));
  }
  if (range.gte && range.lt && range.gte >= range.lt) {
    throw new InvalidDateRangeError("from must not be after to");
  }
  return range;
};
