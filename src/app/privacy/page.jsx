import Link from "next/link";
import DeleteAccountForm from "@/components/DeleteAccountForm";
import { ORG_CONTACT_EMAIL, SITE_NAME, SITE_URL } from "@/utils/siteConfig";

export const metadata = {
  title: "Privacy Policy",
  description: `What ${SITE_NAME} collects on the website, Windows app and Android app, why, how long it is kept, and how to use your privacy rights wherever you live.`,
  alternates: { canonical: `${SITE_URL}/privacy` },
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

export default function PrivacyPage() {
  return (
    <main className="page max-w-4xl text-white">
      <article>
        <header className="border-b border-white/10 pb-6">
          <p className="eyebrow">Legal</p>
          <h1 className="mt-2 text-3xl font-bold sm:text-4xl">Privacy Policy</h1>
          <p className="mt-3 text-sm text-[var(--muted)]">Last updated: December 15, 2026</p>
          <p className="mt-4 max-w-3xl text-sm leading-7 text-[#c9d4de]">
            This policy covers the {SITE_NAME} website, the {SITE_NAME} app for Windows and the
            {" "}{SITE_NAME} app for Android. It explains what we collect, why, how long we keep it,
            who helps us run the service, and how you can see, export, correct or delete your data.
            The same rights and protections apply to everyone, wherever you live. If the law where
            you live gives you more protection, you get that too.
          </p>
        </header>

        <Section id="who-we-are" title="1. Who we are">
          <p className={bodyClass}>
            {SITE_NAME} is an independent music service. The operator of {SITE_NAME} is responsible
            for your personal data (the &quot;controller&quot;). For any privacy question or request,
            email <Email />. We do not have a separate data protection officer; requests go directly
            to the person who runs the service.
          </p>
        </Section>

        <Section id="information-we-collect" title="2. What we collect">
          <p className={bodyClass}><strong>Account details.</strong> Display name, email address,
            profile image and, for password accounts, a securely hashed password. If you sign in
            with Google, we receive the name, email address and profile image Google shares for
            sign-in. We never see your Google password.</p>
          <p className={bodyClass}><strong>Your library and activity.</strong> Favourite tracks and
            when you added them, listening history and completed plays, recent searches, skipped
            tracks, followed artists, items marked &quot;not interested&quot;, snoozed tracks,
            playlists (names, tracks, dates, visibility and collaborators) and
            the genres you choose. Someone becomes a collaborator on a playlist only after they
            accept the owner&apos;s invite; until then the owner is not told whether the email has an account.</p>
          <p className={bodyClass}><strong>Song requests.</strong> When you use &quot;Request this song&quot;,
            we keep the text you typed, your account, when you asked and whether we found the song.</p>
          <p className={bodyClass}><strong>Settings.</strong> Playback, sound, crossfade and saved song-to-song transitions,
            playlist mix and Kasa Mix choices, lyrics, appearance, data-saving, explicit-content and
            notification choices.</p>
          <p className={bodyClass}><strong>Jam and shared listening.</strong> When you start or join
            a Jam or a shared radio, the people in that session see your display name, profile image
            and what is playing, and the host can remove listeners. Session details are kept only
            while the session is active, plus a short list of removed listeners so they cannot
            rejoin the same session. A named Jam you save keeps its name, queue and members for up
            to 400 days after you last open it, or until you delete it or your account.</p>
          <p className={bodyClass}><strong>Optional listening insights.</strong> Only if you turn
            them on in Settings: track and event identifiers, timestamps, playback outcomes and
            seconds played. Private sessions are never recorded. Turning insights off deletes them.
            While insights are on we also keep yearly totals for Your Year: minutes listened, minutes per month, and
            your most-played songs. To count each song once per account for Week on Kasa, we keep a keyed, one-way
            marker of the songs you finished this week; it expires within two weeks and is deleted with your account
            or when you turn listening insights off.</p>
          <p className={bodyClass}><strong>Friends.</strong> If you add friends with a friend link, we store the
            link between your accounts so you appear in each other&rsquo;s Friends list with your display name and picture.
            Only if you turn on &ldquo;Show what I&rsquo;m playing to friends&rdquo; do your friends also see your latest
            song. Removing a friend or deleting your account removes the link for both of you.</p>
          <p className={bodyClass}><strong>Remote.</strong> While HeyKasa is open and you&rsquo;re signed in, each of
            your devices tells your other devices its type (for example &ldquo;Windows app&rdquo;), what it&rsquo;s
            playing, how far into the song it is and whether it&rsquo;s paused, so you can control it from another device.
            When you move your music from one device to another, they also share the queue and where you are in the song.
            These messages go only to your own account&rsquo;s signed-in devices through our realtime provider and aren&rsquo;t stored.</p>
          <p className={bodyClass}><strong>Technical data.</strong> Our hosting providers process
            standard request information, such as IP address, browser and device type, request
            timing and error or security logs, to deliver and protect the service. Our own error
            logs use correlation identifiers rather than the content of your requests. Support
            diagnostics stay in your browser&apos;s memory, exclude account identifiers, search
            terms, track titles and tokens, and are only shared if you download and send them. To limit abuse we store keyed hashes of IP
            addresses or account identifiers for the length of each rate-limit window (minutes to a day).</p>
          <p className={bodyClass}><strong>Short-lived security data.</strong> Email verification
            links (valid for 1 hour), password-reset links (15 minutes) and signed sign-in sessions
            (up to 30 days).</p>
          <p className={bodyClass}>We do not collect payment details, precise location, contacts,
            photos, microphone or camera input.</p>
        </Section>

        <Section id="apps" title="3. The Windows and Android apps">
          <p className={bodyClass}>Both apps open the same {SITE_NAME} service, so everything in this
            policy applies to them. In addition:</p>
          <ul className={listClass}>
            <li><strong>Windows app.</strong> Stores your app settings (such as start with Windows,
              tray behaviour, appearance and update channel) on your computer. It checks for updates
              by downloading release information from GitHub, which sees your IP address. If you turn
              on Discord listening activity, the app sends the song title, artist, artwork and,
              during a Jam, its join code to the Discord app on your computer, which shows them on
              your profile; turn it off in Settings at any time.</li>
            <li><strong>Android app.</strong> Uses the Internet, network-state, wake-lock and
              foreground media-playback permissions so music keeps playing with the screen off and
              shows playback controls. It does not request location, contacts, storage, microphone
              or camera access. It checks for updates the same way as the Windows app.</li>
            <li>Uninstalling an app removes the data it stored on your device. It does not delete
              your account; see section 10 for that.</li>
          </ul>
        </Section>

        <Section id="how-we-use" title="4. Why we use it (and our legal basis)">
          <ul className={listClass}>
            <li><strong>To provide the service you asked for</strong> (performance of our agreement
              with you): sign-in, your library, playlists, playback, song requests, Jam, sync between devices and
              account emails.</li>
            <li><strong>To personalise and improve it</strong> (legitimate interests): recommendations,
              radio, search results and fixing errors. You can object at any time (see section 9).</li>
            <li><strong>Optional features</strong> (your consent): listening insights, browser
              notifications and Discord listening activity. You can withdraw consent in Settings at any
              time; this does not affect earlier processing.</li>
            <li><strong>Safety and security</strong> (legitimate interests and legal obligations):
              preventing abuse, fraud and excessive automated requests, enforcing our Terms and
              responding to lawful requests.</li>
          </ul>
          <p className={bodyClass}>We do not sell or rent personal data, we do not share it for
            cross-context behavioural advertising, and we do not make decisions with legal or
            similarly significant effects about you by automated means alone.</p>
        </Section>

        <Section id="third-parties" title="5. Services we rely on">
          <p className={bodyClass}>These providers process data on our behalf or when you use a
            feature that depends on them. Each gets only what that feature needs.</p>
          <ul className={listClass}>
            <li><strong>YouTube API Services (Google).</strong> {SITE_NAME} uses YouTube API Services
              to search for music, to play it and to look up songs you request. When a song is not in our open-data
              catalog, we may look up its title, channel and length with the YouTube API; we refresh
              or delete that information within 30 days. We do not access your YouTube or Google
              account through the YouTube API. Playback happens in YouTube&apos;s embedded player, which may
              set its own cookies and receive your IP address and device information. By using
              {" "}{SITE_NAME} you also agree to the{" "}
              <External href="https://www.youtube.com/t/terms">YouTube Terms of Service</External>,
              and Google&apos;s handling of that data is described in the{" "}
              <External href="https://policies.google.com/privacy">Google Privacy Policy</External>.</li>
            <li><strong>Google sign-in.</strong> If you sign in with Google, you can remove{" "}
              {SITE_NAME}&apos;s access at any time from your{" "}
              <External href="https://myaccount.google.com/connections">Google account connections</External>.</li>
            <li><strong>Vercel</strong> hosts the website and its servers.</li>
            <li><strong>Our database host</strong> stores your account and library.</li>
            <li><strong>Supabase</strong> relays live Jam and shared-radio sessions, and Remote messages between your own devices.</li>
            <li><strong>LRCLIB</strong> provides lyrics; we send it the track title and artist,
              not your identity.</li>
            <li><strong>MusicBrainz</strong> and <strong>YouTube search</strong> receive the text of
              songs you request, not your identity.</li>
            <li id="sources"><strong>Song information sources.</strong> Song, artist and genre information comes
              from MusicBrainz, ListenBrainz, AcousticBrainz, Wikidata and Discogs. Genre tags are from
              MusicBrainz (<External href="https://metabrainz.org">metabrainz.org</External>) under{" "}
              <External href="https://creativecommons.org/licenses/by-nc-sa/3.0/">CC BY-NC-SA 3.0</External>;
              the rest is{" "}
              <External href="https://creativecommons.org/publicdomain/zero/1.0/">CC0</External>.</li>
            <li><strong>Discord</strong>, only if you turn on Discord listening activity in the Windows app.</li>
            <li><strong>GitHub</strong> hosts the Windows and Android app downloads and update files.</li>
            <li><strong>Our email provider</strong> sends verification, password-reset and account emails.</li>
          </ul>
          <p className={bodyClass}>We may also disclose information when the law requires it, or
            when it is reasonably necessary to protect people, rights holders or the service. If{" "}
            {SITE_NAME} is ever transferred to someone else, this policy will continue to apply to
            your data, and we will tell you before any change to how it is used.</p>
        </Section>

        <Section id="cookies" title="6. Cookies and local storage">
          <p className={bodyClass}>We use a sign-in session cookie and security cookies that are
            strictly necessary for the service. Your browser&apos;s local storage keeps your
            settings, player state and recent searches on your device so the app loads quickly.
            Files you add under &ldquo;Your files&rdquo; stay in this browser on this device; they
            are kept separately for each account and for guests, are never uploaded to us or shared,
            and &ldquo;Remove&rdquo; deletes them there. To let you browse your library offline, the
            app keeps a copy of your liked songs, playlists, history, followed artists and recently
            seen artwork in your browser&apos;s cache on that device, for up to 30 days. Signing out
            or deleting your account clears it.
            We do not use advertising or third-party analytics cookies. YouTube&apos;s embedded
            player may set its own cookies when music plays (see section 5).</p>
        </Section>

        <Section id="transfers" title="7. International transfers">
          <p className={bodyClass}>Our providers run servers in several countries, so your data may
            be processed outside the country where you live. Where the law requires it, we rely on
            recognised safeguards for these transfers, such as the providers&apos; standard data
            protection contracts, and we only use providers that commit to protecting personal data.</p>
        </Section>

        <Section id="retention" title="8. How long we keep it">
          <ul className={listClass}>
            <li>Account, library, playlists and settings: until you delete your account.</li>
            <li>Song requests: until 30 days after we answer them, or until you delete your account.</li>
            <li>Listening insights: up to 30 days and at most 1,000 observations, and deleted when you turn insights off.</li>
            <li>Your Year totals: the current and previous year only, and deleted when you turn insights off.</li>
            <li>Snoozed tracks: 7 days.</li>
            <li>Verification links: 1 hour. Password-reset links: 15 minutes. Sign-in sessions: up to 30 days.</li>
            <li>Jam and shared-radio sessions: while the session is active. A named Jam you save keeps its
              name, queue and members for up to 400 days after you last open it, or until you delete it
              or your account.</li>
            <li>Offline copy of your library in your browser: up to 30 days, and cleared when you sign out or delete your account.</li>
            <li>Rate-limit records: for the length of each rate-limit window (minutes to a day).</li>
            <li>Server and security logs: only as long as our hosting provider keeps them for operating the service.</li>
            <li>Backups: deleted data can remain in routine backups until they rotate out, and is not restored into the service.</li>
          </ul>
        </Section>

        <Section id="your-rights" title="9. Your rights">
          <p className={bodyClass}>Wherever you live, you can:</p>
          <ul className={listClass}>
            <li>see what data we hold about you and get a copy of it, using <strong>Export my data</strong> in Settings or by email;</li>
            <li>correct your details in Settings or by email;</li>
            <li>delete your account and its data (section 10);</li>
            <li>take your data elsewhere: the export is a JSON file other services can read;</li>
            <li>object to, or ask us to limit, personalisation and other uses based on legitimate interests;</li>
            <li>withdraw consent for optional features at any time;</li>
            <li>complain to the data protection or consumer authority where you live.</li>
          </ul>
          <p className={bodyClass}>Email <Email /> for any request we cannot handle in the app. We
            answer within 30 days, may ask you to confirm you own the account, never charge for a
            reasonable request, and will not treat you differently for using your rights. If the
            law where you live sets a shorter deadline or gives you more rights, we follow it.</p>
        </Section>

        <Section id="data-deletion-request-workflow" title="10. Delete your account">
          <p className={bodyClass}>
            Before deleting, you can download your export or ask us to send a JSON attachment to your
            verified email address. It contains personal data, including listening history and searches.
            Deleting your account does not remove copies from your email or devices.
          </p>
          <p className={bodyClass}>
            While signed in, use the control below, confirm that you understand deletion is permanent and
            type <strong>DELETE</strong> to send a permanent deletion request. The request deletes your account profile and password record, account data,
            favorites, history, searches, song requests, preferences, saved Jams, and playlists you own. It also removes your account
            from other playlists&apos; collaborator, invite and like lists, removes references to your deleted
            playlists, and deletes personal genres you created.
            Account-related data cached in this browser is cleared, and you will be signed out after the
            request succeeds. Signing in later with the same Google account creates a new empty account; it
            does not restore deleted data. If you saved your export first, you can add your playlists,
            liked songs, followed artists and settings to a new account with &quot;Restore from export&quot;
            in Settings. We do not keep a copy for you, so the file you downloaded is the only way back.
          </p>
          <div className="mt-5">
            <DeleteAccountForm />
          </div>
          <p className={`${bodyClass} mt-5`}>
            Deletion is permanent and cannot be undone. Residual copies may remain temporarily in routine
            backups or security logs until their normal retention cycle ends. If you cannot sign in,
            email <Email /> from the address on the account and we will delete it for you.
          </p>
        </Section>

        <Section id="children" title="11. Children">
          <p className={bodyClass}>{SITE_NAME} is not meant for children under 13. Where the law in
            your country sets a higher age for agreeing to the use of personal data (up to 16 in
            some places), you need a parent or guardian&apos;s permission to create an account
            below that age. If we learn that we hold data about a child without the required
            permission, we delete it. Parents and guardians can contact us at <Email />.</p>
        </Section>

        <Section id="security" title="12. Security">
          <p className={bodyClass}>Passwords are hashed, connections use HTTPS, email verification and
            password-reset tokens are stored only as hashes, and requests are rate-limited against abuse. No system is perfectly secure; if a breach puts your data at
            risk, we will tell you and the relevant authorities as the law requires.</p>
        </Section>

        <Section id="policy-changes" title="13. Changes to this policy">
          <p className={bodyClass}>We update this policy when the service or the law changes. The date
            at the top shows the latest version. For important changes we will also show a notice in
            the app or email account holders before the change takes effect. Read our{" "}
            <Link href="/terms" className={linkClass}>Terms of Service</Link> for the rules of using{" "}
            {SITE_NAME}.</p>
        </Section>

        <Section id="contact" title="14. Contact" last>
          <p className={bodyClass}>Questions, requests or complaints: <Email />.</p>
        </Section>
      </article>
    </main>
  );
}
