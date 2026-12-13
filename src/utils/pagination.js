// OWASP A04: clamp client-supplied paging so `?limit=1000000` can't dump a whole table
// and non-numeric input can't reach Prisma as NaN.
export const clampPaging = (rawPage, rawLimit, defaultLimit = 20, maxLimit = 100) => {
  const page = Math.max(1, Number.parseInt(rawPage, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(rawLimit, 10) || defaultLimit));
  return { page, limit };
};
