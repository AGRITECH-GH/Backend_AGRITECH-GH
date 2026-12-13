// The commission an agent may charge, as a percentage of a farmer's sale.

const DEFAULTS = { min: 2, max: 10, suggested: 5 };

const readPercentage = (name, fallback) => {
  const value = process.env[name]?.trim();
  if (!value) return fallback;
  const number = Number(value);
  if (!(number >= 0 && number <= 100)) {
    throw new Error(`${name} must be a number from 0 to 100`);
  }
  return number;
};

const readCommissionRange = () => {
  const min = readPercentage("COMMISSION_RATE_MIN", DEFAULTS.min);
  const max = readPercentage("COMMISSION_RATE_MAX", DEFAULTS.max);
  const suggested = readPercentage("COMMISSION_RATE_SUGGESTED", DEFAULTS.suggested);
  if (!(min <= suggested && suggested <= max)) {
    throw new Error(
      "COMMISSION_RATE_SUGGESTED must lie between COMMISSION_RATE_MIN and COMMISSION_RATE_MAX",
    );
  }
  return Object.freeze({ min, max, suggested });
};

// Read once at startup, so a wrong setting stops the server instead of a sign-up
export const COMMISSION_RANGE = readCommissionRange();

export const COMMISSION_RANGE_MESSAGE = `Commission rate must be between ${COMMISSION_RANGE.min}% and ${COMMISSION_RANGE.max}%`;

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";

export const isCommissionRateAllowed = (rate) =>
  !isBlank(rate) && Number(rate) >= COMMISSION_RANGE.min && Number(rate) <= COMMISSION_RANGE.max;

/** The nearest allowed rate, for agents who set theirs before the range existed. */
export const clampCommissionRate = (rate) =>
  Math.min(COMMISSION_RANGE.max, Math.max(COMMISSION_RANGE.min, Number(rate)));
