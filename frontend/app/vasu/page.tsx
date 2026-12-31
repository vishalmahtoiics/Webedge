import Image from 'next/image';
import Link from 'next/link';
import { Orb } from '@/components/vasu/orb';
import { currentRelease } from '@/lib/vasu/release';

const SAY = [
  ['Aaj bahut thak gaya yaar', 'Just talk. It answers out loud, in the language you used.', 'Everywhere'],
  ['Play Arijit Singh on YouTube', 'Plays it on Android. In a browser, opens the results.', 'Everywhere'],
  ['Remember my sister’s birthday is 12 March', 'Keeps it for next time, on every device.', 'Everywhere'],
  ['Open YouTube on my tablet', 'You can ask here in the browser, and it happens on the tablet.', 'Android'],
  ['Tell Ravi I’ll be ten minutes late', 'Writes the WhatsApp message and shows it to you first.', 'Android'],
  ['What are my latest notifications?', 'Sums them up, and reads one out if you ask.', 'Android'],
] as const;

export default function VasuPage() {
  const release = currentRelease();
  return (
    <div className="v-site">
      <header className="v-top">
        <Link href="/vasu" className="v-name">Vasu</Link>
        <nav aria-label="Main">
          <a href="#say">What to say</a>
          <a href="#android">Android app</a>
          <Link href="/vasu/talk">Talk</Link>
        </nav>
      </header>

      <main>
        <section className="v-hero">
          <Orb mood="idle" className="v-orb" />
          <div>
            <h1>Vasu, your own voice assistant</h1>
            <p>Talk in Hindi, English or both at once. Vasu answers out loud, remembers what you tell it, and can work your Android tablet and phone.</p>
            <p className="v-actions">
              <Link className="v-button" href="/vasu/talk">Talk in your browser</Link>
              <a className="v-button v-quiet" href="#android">Get the Android app</a>
            </p>
          </div>
        </section>

        <section id="say" className="v-say">
          <h2>Say it the way you’d say it to a friend</h2>
          <ul>
            {SAY.map(([words, result, where]) => (
              <li key={words}>
                <strong>“{words}”</strong>
                <span>{result}</span>
                <em data-where={where}>{where === 'Android' ? 'Needs the Android app' : 'Browser and Android'}</em>
              </li>
            ))}
          </ul>
        </section>

        <section className="v-shot">
          <div>
            <h2>It asks before it acts</h2>
            <p>Calls, messages and taps inside other apps wait for your yes. You see the exact words before they go, and you can answer by voice.</p>
            <p>Cut in whenever you like. Start talking and Vasu stops to listen.</p>
          </div>
          <figure>
            <Image src="/vasu/app-approval.webp" width={1600} height={1000} alt="The tablet app asking to approve a WhatsApp message to Ravi, with Approve and Don’t buttons" />
            <figcaption>The tablet app, with a sample conversation</figcaption>
          </figure>
        </section>

        <section className="v-shot v-near">
          <div>
            <h2>Sitting in, only when invited</h2>
            <p>On the Android app, Vasu can follow a conversation in the room and join in when someone says its name. Afterwards you get a summary.</p>
            <p>It starts only when you switch it on and confirm that everyone agreed. A red banner stays up the whole time, and you can pause, stop or delete it.</p>
          </div>
          <figure>
            <Image src="/vasu/app-nearby.webp" width={1600} height={1000} alt="The tablet app showing a live transcript with two speakers under a red banner that says Listening to this conversation" />
            <figcaption>Nearby mode, with a sample conversation</figcaption>
          </figure>
        </section>

        <section id="android" className="v-android">
          <Image src="/vasu/app-phone.webp" width={720} height={1561} alt="The phone app while Vasu is speaking" />
          <div>
            <h2>Put it on your tablet or phone</h2>
            {release ? (
              <p className="v-actions">
                <a className="v-button" href={release.url} download>Download for Android</a>
                <span>Version {release.version}, {release.megabytes} MB. Needs Android {release.android} or later.</span>
              </p>
            ) : (
              <p className="v-soon">The Android app isn’t ready to download yet. It will appear here. Until then, <Link href="/vasu/talk">talk in your browser</Link>.</p>
            )}
            <ol>
              <li><strong>Install it.</strong> Open the downloaded file. Android will ask you to allow installs from your browser.</li>
              <li><strong>Get a code.</strong> In the WebEdge panel, open AI Assistant, then Devices, and create a pairing code.</li>
              <li><strong>Pair and talk.</strong> Type the code in the app. Each phone permission is asked for when you turn on what needs it.</li>
            </ol>
          </div>
        </section>
      </main>

      <footer className="v-foot">
        <span>Vasu works with your WebEdge panel account.</span>
        <Link href="/admin/login">Open the panel</Link>
      </footer>
    </div>
  );
}
