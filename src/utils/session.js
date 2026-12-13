import jwt from "jsonwebtoken";

const ACCESS_TOKEN_EXPIRES = process.env.JWT_ACCESS_EXPIRES || "30m";
const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_DAYS = 7;
const REMEMBERED_SESSION_DAYS = 30;

/** A short-lived token for API calls. */
export const signAccessToken = (user) =>
  jwt.sign(
    {
      id: user.id,
      role: user.role,
      isVerified: user.isVerified,
      // Until a temporary password is replaced, `authenticate` refuses this token
      ...(user.mustChangePassword && { mustChangePassword: true }),
    },
    process.env.JWT_ACCESS_SECRET,
    { expiresIn: ACCESS_TOKEN_EXPIRES },
  );

/** Signs the user in: sets the refresh cookie and returns an access token. */
export const startSession = (res, user, { rememberMe = false } = {}) => {
  const days = rememberMe ? REMEMBERED_SESSION_DAYS : SESSION_DAYS;
  const refreshToken = jwt.sign(
    { id: user.id, role: user.role, tv: user.tokenVersion ?? 0 },
    process.env.JWT_REFRESH_SECRET,
    { expiresIn: `${days}d` },
  );

  res.cookie("refreshToken", refreshToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    maxAge: days * DAY_MS,
  });

  return signAccessToken(user);
};
