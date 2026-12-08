// Download a file the page made. The Android app's WebView can't open blob:
// links, so there the file goes as a data: link, which the app saves to Downloads.
export function isAndroidApp(userAgent = globalThis.navigator?.userAgent || "") {
  return /\bHayKasaAndroid\//.test(userAgent);
}

function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function saveFile(blob, name) {
  const android = isAndroidApp();
  const href = android ? await dataUrl(blob) : URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  if (!android) setTimeout(() => URL.revokeObjectURL(href), 0);
}
