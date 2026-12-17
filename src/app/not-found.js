import NotFoundPlaybackGuard from "@/components/Layout/NotFoundPlaybackGuard";
import StatusScreen from "@/components/StatusScreen/StatusScreen";
import NotFoundCountdown from "@/components/StatusScreen/NotFoundCountdown";
import { statusPage } from "@/utils/statusPages.mjs";
import { SITE_URL, SITE_NAME } from "@/utils/siteConfig";

export const metadata = {
  title: "Page Not Found",
  description: `The page you are looking for does not exist on ${SITE_NAME}. Head back to the home page and keep listening.`,
  alternates: { canonical: `${SITE_URL}/` },
  robots: { index: false, follow: true },
};

// Next.js serves this with a real 404 status for any unknown address.
export default function NotFound() {
  const page = statusPage(404);
  return (
    <>
      <NotFoundPlaybackGuard />
      <StatusScreen {...page}>
        <NotFoundCountdown />
      </StatusScreen>
    </>
  );
}
