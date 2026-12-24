import { accountEmail } from "./AccountEmail.js";

export function getVerificationEmailTemplate(userName, url) {
  return accountEmail({
    title: "Verify your email",
    intro: `Hi ${String(userName || "there").slice(0, 32)}, confirm your email to finish setting up HeyKasa and sync your library across devices.`,
    action: "Verify my email",
    url,
    secondary: "Open the verification link in your browser",
    note: "This link expires in 1 hour. If you didn’t create a HeyKasa account, you can ignore this email.",
  });
}
