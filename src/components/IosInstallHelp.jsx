"use client";

const strong = text => <strong className="text-gray-100">{text}</strong>;

// How to get the invitation-only iPhone app, and how to tell beforehand whether it will run on this iPhone.
export default function IosInstallHelp({ open, onOpenChange }) {
  return <>
    <details open={open} onToggle={event => onOpenChange(event.currentTarget.open)} className="mt-3 border-t border-white/10 pt-3 text-sm">
      <summary className="disclosure flex min-h-11 cursor-pointer items-center font-medium">iPhone installation help</summary>
      <div className="space-y-3 pt-2 leading-6 text-[#9aa8b5]">
        <h3 className="font-semibold text-gray-100">Check that you can use it</h3>
        <p>The app works on your iPhone only if all three are true.</p>
        <ul className="list-disc space-y-2 pl-5">
          <li>{strong("iOS 17 or later.")} Check in Settings → General → About → iOS Version.</li>
          <li>{strong("Your iPhone is registered.")} Apple allows this app only on iPhones added to the build before it was signed. Ask the person who invites you to add yours. They need its UDID, which you can see by connecting the iPhone to a computer and selecting it in Finder on a Mac or Apple Devices on Windows.</li>
          <li>{strong("You have a private invitation link.")} It comes from the person who registered your iPhone. Don’t share it.</li>
        </ul>
        <h3 className="font-semibold text-gray-100">Install the app</h3>
        <ol className="list-decimal space-y-2 pl-5">
          <li>Open the invitation link in {strong("Safari")} on that iPhone. If it opens in another app, copy the link and paste it into Safari.</li>
          <li>Tap {strong("Install on iPhone")}, then tap {strong("Install")} when iOS asks. Download IPA only saves a copy of the file.</li>
          <li>Go to your Home Screen and wait for the HeyKasa icon to finish loading.</li>
          <li>Open HeyKasa. If iOS says Developer Mode is required, turn it on in {strong("Settings → Privacy & Security → Developer Mode")}, restart the iPhone and confirm. Turn it on only if you trust the person who sent the app.</li>
        </ol>
        <h3 className="font-semibold text-gray-100">If it doesn’t work</h3>
        <ul className="list-disc space-y-2 pl-5">
          <li>{strong("No install button:")} access from an invitation lasts 30 minutes. Open the link again, or ask for a new one.</li>
          <li>{strong("“Unable to Install”:")} your iPhone is probably not registered for this build. Ask for a build that includes it.</li>
        </ul>
      </div>
    </details>
    <details className="mt-3 border-t border-white/10 pt-3 text-sm">
      <summary className="disclosure flex min-h-11 cursor-pointer items-center font-medium">No invitation? Add the web app to your iPhone</summary>
      <p className="pt-2 leading-6 text-[#9aa8b5]">This works on any iPhone. Open HeyKasa in Safari, tap Share, choose Add to Home Screen and tap Add.</p>
    </details>
  </>;
}
