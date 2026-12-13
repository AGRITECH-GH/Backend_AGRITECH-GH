import jwt from "jsonwebtoken";

const requireToken = ({ allowTemporaryPassword }) => (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ message: "No token provided" });
    }

    const token = authHeader.split(" ")[1];

    const decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET);

    if (decoded.mustChangePassword && !allowTemporaryPassword) {
      return res.status(403).json({
        message: "Choose your own password before you continue",
        code: "PASSWORD_CHANGE_REQUIRED",
      });
    }
    req.user = decoded;

    next();
  } catch (error) {
    return res.status(401).json({ message: "Invalid or expired token" });
  }
};

const authenticate = requireToken({ allowTemporaryPassword: false });

/** Only for what someone with a temporary password needs: seeing who they are and replacing it. */
const authenticateAnyPassword = requireToken({ allowTemporaryPassword: true });

/**
 * For public routes that show signed-in callers more. A missing or bad token
 * leaves the caller a guest; `req.hasInvalidToken` marks the bad one.
 */
const authenticateOptionally = (req, res, next) => {
  const [scheme, token] = (req.headers.authorization ?? "").split(" ");
  if (scheme !== "Bearer" || !token) return next();

  try {
    const decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET);
    // With a temporary password the caller is still a guest
    if (!decoded.mustChangePassword) req.user = decoded;
  } catch {
    req.hasInvalidToken = true;
  }
  return next();
};

const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        message: "You do not have permission to perform this action",
      });
    }
    next();
  };
};

export { authenticate, authenticateAnyPassword, authenticateOptionally, authorize };
