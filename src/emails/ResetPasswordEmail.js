import { accountEmail } from "./AccountEmail.js";

export function getResetPasswordTemplate(url) {
  return accountEmail({
    title: "Reset your password",
    intro: "We received a request to reset your HeyKasa password. Use this link within 15 minutes to choose a new one.",
    action: "Choose a new password",
    url,
    secondary: "Open the password reset link in your browser",
    note: "If you didn’t request this, ignore this email. Your password will stay the same. Never share this link.",
  });
}
