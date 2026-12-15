import Link from "next/link";
import { ORG_CONTACT_EMAIL, SITE_NAME, SITE_URL } from "@/utils/siteConfig";

export const metadata = {
  title: "Terms of Service",
  description: `The rules for using ${SITE_NAME} on the web, on Windows and on Android, written to respect consumer rights wherever you live.`,
  alternates: { canonical: `${SITE_URL}/terms` },
};

const linkClass = "text-[var(--accent)] underline underline-offset-4";
const bodyClass = "mt-4 text-sm leading-7 text-[#c9d4de]";
const listClass = "mt-4 list-disc space-y-2 pl-5 text-sm leading-7 text-[#c9d4de]";

function Section({ id, title, children, last = false }) {
  return (
    <section className={`${last ? "" : "border-b border-white/10 "}py-8`} aria-labelledby={id}>
      <h2 id={id} className="text-2xl font-bold">{title}</h2>
      {children}
    </section>
  );
}

function External({ href, children }) {
  return <a href={href} className={linkClass} target="_blank" rel="noopener noreferrer">{children}</a>;
}

function Email() {
  return <a href={`mailto:${ORG_CONTACT_EMAIL}`} className={linkClass}>{ORG_CONTACT_EMAIL}</a>;
}

export default function TermsPage() {
  return (
    <main className="page max-w-4xl text-white">
      <article>
        <header className="border-b border-white/10 pb-6">
          <p className="eyebrow">Legal</p>
          <h1 className="mt-2 text-3xl font-bold sm:text-4xl">Terms of Service</h1>
          <p className="mt-3 text-sm text-[var(--muted)]">Last updated: December 15, 2026</p>
          <p className="mt-4 max-w-3xl text-sm leading-7 text-[#c9d4de]">
            These terms are the agreement between you and the operator of {SITE_NAME} for using the
            {" "}{SITE_NAME} website, the Windows app and the Android app. They are written to work
            for people everywhere. Nothing in them takes away rights that the consumer or privacy
            laws where you live give you and that cannot be waived by contract.
          </p>
        </header>

        <Section id="acceptance" title="1. Agreeing to these terms">
          <p className={bodyClass}>By using {SITE_NAME} or creating an account, you agree to these
            terms, our <Link href="/privacy" className={linkClass}>Privacy Policy</Link> and our{" "}
            <Link href="/dmca" className={linkClass}>copyright (DMCA) policy</Link>. If you do not
            agree, please do not use the service.</p>
          <p className={bodyClass}>You must be at least 13, or older if the law where you live
            requires it to agree to these terms yourself. Below that age you need a parent or
            guardian to agree for you. If you use {SITE_NAME} for someone else, you confirm you have
            their permission.</p>
        </Section>

        <Section id="service" title="2. What HeyKasa is">
          <p className={bodyClass}>{SITE_NAME} helps you search for, play and organise music from
            third-party sources, mainly YouTube, with features such as playlists, radio, lyrics, Jam
            sessions, crossfade and personal recommendations. {SITE_NAME} does not host or own the
            music. Songs, artwork and lyrics belong to their rights holders and can change or
            disappear when a source removes them. Music from YouTube cannot be downloaded through
            {" "}{SITE_NAME}.</p>
          <p className={bodyClass}>Song details, artist pages and lists come from {SITE_NAME}&apos;s own
            catalog built from open music databases; it may be incomplete or wrong, and a song you
            request may not be added. Song, artist and genre information comes from MusicBrainz,
            ListenBrainz, AcousticBrainz, Wikidata and Discogs. Genre tags are from MusicBrainz
            (<External href="https://metabrainz.org">metabrainz.org</External>) under{" "}
            <External href="https://creativecommons.org/licenses/by-nc-sa/3.0/">CC BY-NC-SA 3.0</External>;
            the rest is{" "}
            <External href="https://creativecommons.org/publicdomain/zero/1.0/">CC0</External>.</p>
          <p className={bodyClass}>Under Your files you can play music stored on your own device; those
            files never leave the device, and you are responsible for having the right to play them.</p>
          <p className={bodyClass}>{SITE_NAME} is provided free of charge. We can add, change or remove
            features, and we will try to give notice before removing something important.</p>
        </Section>

        <Section id="youtube" title="3. YouTube">
          <p className={bodyClass}>{SITE_NAME} uses YouTube API Services. By using {SITE_NAME} you also
            agree to be bound by the{" "}
            <External href="https://www.youtube.com/t/terms">YouTube Terms of Service</External>.
            Google&apos;s handling of data is described in the{" "}
            <External href="https://policies.google.com/privacy">Google Privacy Policy</External>.
            Playback uses YouTube&apos;s own player, and you must not use {SITE_NAME} to get around
            YouTube&apos;s rules, such as by separating audio from videos to keep or redistribute it.</p>
        </Section>

        <Section id="account" title="4. Your account">
          <p className={bodyClass}>Give accurate details, keep your password secret and tell us at{" "}
            <Email /> if you think someone else has used your account. You are responsible for what
            happens in your account unless it was caused by our failure or by someone you did not
            authorise despite reasonable care. We may ask you to verify your email or pass security
            checks to protect accounts.</p>
        </Section>

        <Section id="conduct" title="5. Using HeyKasa fairly">
          <p className={bodyClass}>You must not:</p>
          <ul className={listClass}>
            <li>break the law or anyone&apos;s rights, including copyright, trademark and privacy;</li>
            <li>copy, redistribute, sell or publicly perform music or other content without permission;</li>
            <li>get around access controls, rate limits, security features or content protections;</li>
            <li>use bots, scrapers or bulk requests, or try to disrupt or overload the service;</li>
            <li>send song requests in bulk, automate them, or use them to send anything other than a
              song and artist name;</li>
            <li>access someone else&apos;s account, impersonate anyone or create deceptive accounts;</li>
            <li>share malware, spam, or abusive, hateful or illegal material, including in playlist names,
              descriptions, covers or Jam sessions;</li>
            <li>fake listening activity or manipulate search, recommendations or other metrics.</li>
          </ul>
        </Section>

        <Section id="your-content" title="6. Your playlists and content">
          <p className={bodyClass}>You keep ownership of what you create, such as playlist names,
            descriptions and cover images. You give us permission to store and display it as needed
            to run the service, including showing public playlists to other people. You can make a
            playlist private or delete it at any time. Only upload covers and text you have the right
            to use.</p>
        </Section>

        <Section id="copyright" title="7. Copyright complaints">
          <p className={bodyClass}>If you believe something on {SITE_NAME} infringes your rights, follow
            our <Link href="/dmca" className={linkClass}>copyright (DMCA) policy</Link>. We act on valid
            notices wherever the rights holder is based, and may close the accounts of repeat infringers.</p>
        </Section>

        <Section id="apps" title="8. The Windows and Android apps">
          <p className={bodyClass}>We grant you a personal, free, non-transferable right to install
            and use the {SITE_NAME} apps on devices you own or control. The Windows app downloads newer
            versions automatically to fix bugs and keep you secure, and installs them the next time you
            quit it unless you turn automatic updates off in the app&apos;s settings. The Android app
            tells you when an update is ready. Some app builds are not code-signed yet, so your device may show a warning before you
            install them; only download them from the {SITE_NAME} website. Do not reverse engineer the
            apps except where the law allows it.</p>
        </Section>

        <Section id="suspension" title="9. Suspending or closing accounts">
          <p className={bodyClass}>We may limit or suspend an account that seriously or repeatedly
            breaks these terms, puts others at risk or is required to be closed by law. Where we can,
            we will tell you why and give you a chance to respond or export your data first. You can
            delete your account at any time from the{" "}
            <Link href="/privacy#data-deletion-request-workflow" className={linkClass}>Privacy Policy</Link> page.</p>
        </Section>

        <Section id="warranty" title="10. No guarantees">
          <p className={bodyClass}>{SITE_NAME} is a free service provided &quot;as is&quot; and
            &quot;as available&quot;. To the extent the law allows, we do not promise that every song,
            feature or integration will always be available, accurate or free of errors. Keep your
            own copy of anything you cannot afford to lose; the data export in Settings can help.</p>
        </Section>

        <Section id="liability" title="11. Limits on liability">
          <p className={bodyClass}>To the extent the law allows, we are not liable for indirect or
            unforeseeable losses, loss of data you could have exported, or problems caused by
            third-party services such as YouTube. These limits do not apply to liability that cannot
            be limited by law, such as for death or personal injury caused by negligence, fraud, or
            your mandatory consumer rights.</p>
        </Section>

        <Section id="disputes" title="12. Disputes and applicable law">
          <p className={bodyClass}>If you have a problem, email <Email /> first and we will try to
            solve it within 30 days. If we cannot, you may take the matter to the courts or consumer
            bodies available to you where you live. Mandatory consumer protection laws of your
            country of residence continue to apply, whatever these terms say.</p>
        </Section>

        <Section id="changes" title="13. Changes to these terms">
          <p className={bodyClass}>We may update these terms when the service or the law changes. For
            important changes we will show a notice in the app or email account holders before they
            take effect. If you do not accept the new terms, you can stop using {SITE_NAME} and delete
            your account; continuing to use it after the change means you accept them.</p>
        </Section>

        <Section id="contact" title="14. Contact" last>
          <p className={bodyClass}>Questions about these terms: <Email />.</p>
        </Section>
      </article>
    </main>
  );
}
