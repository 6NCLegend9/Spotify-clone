import LocalFilesView from "@/components/LocalFiles/LocalFilesView";

export const metadata = {
  title: "Your files",
  description: "Music from your device, played with HeyKasa's equalizer. Your files stay on this device.",
  robots: { index: false, follow: false },
};

export default function LocalFilesPage() {
  return <LocalFilesView />;
}
