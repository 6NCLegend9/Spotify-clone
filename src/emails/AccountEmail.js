// Inline styles and table layout keep the action usable in mail clients without a stylesheet.
function escapeHtml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function accountEmail({ title, intro, action, url, note, secondary, secondaryUrl }) {
  const home = new URL(url).origin;
  const link = (href, label) => `<a href="${escapeHtml(href)}" style="color:#75e3ed;text-decoration:underline">${escapeHtml(label)}</a>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;background:#060f1d;color:#eff7ff;font:16px/1.6 Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#060f1d"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#101f34" style="max-width:540px;border:1px solid #294059;border-radius:18px">
<tr><td style="padding:26px 24px;border-bottom:1px solid #294059;color:#ffffff;font:bold 24px Arial,sans-serif">
<img src="${home}/brand/heykasa-email.png" width="30" height="33" alt="" style="vertical-align:middle;border:0"> HeyKasa</td></tr>
<tr><td style="padding:30px 24px;color:#d6e2f0;font:16px/1.6 Arial,sans-serif">
<h1 style="font-size:26px;line-height:1.2;margin:0 0 16px;color:#ffffff">${escapeHtml(title)}</h1>
<p style="margin:0 0 24px">${escapeHtml(intro)}</p>
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="#3cc8d8" style="border-radius:24px;mso-padding-alt:13px 22px">
<a href="${escapeHtml(url)}" style="display:inline-block;padding:13px 22px;color:#061529;font:bold 16px/22px Arial,sans-serif;text-decoration:none">${escapeHtml(action)}</a></td></tr></table>
<p style="margin:20px 0 0;font-size:14px">${link(secondaryUrl || url, secondary)}</p>
<p style="margin:22px 0 0;color:#b5c7db;font-size:14px">${escapeHtml(note)}</p>
</td></tr>
<tr><td style="border-top:1px solid #294059;padding:18px 24px;font:14px/1.6 Arial,sans-serif;color:#b5c7db">
${link(home, "Open HeyKasa")} &nbsp; · &nbsp; ${link(home + "/privacy", "Privacy policy")} &nbsp; · &nbsp; ${link(home + "/terms", "Terms")}
</td></tr></table></td></tr></table></body></html>`;
}

export function exportEmail(signupUrl) {
  return accountEmail({
    title: "Your HeyKasa backup",
    intro: "Save the attached heykasa-data.json somewhere private. It contains personal information, including your listening history and searches. This email does not delete your account.",
    action: "Create a new account",
    url: signupUrl,
    secondary: "Open Settings to restore your data",
    secondaryUrl: new URL("/settings#your-data", signupUrl).href,
    note: "Returning later? Sign in to your new account, go to Settings → Your data → Restore from export and choose the attachment. You can bring back playlists, likes, followed artists and settings. Local music files, sign-in details and privacy permissions are not restored.",
  });
}
