import { notFound } from "next/navigation";
import SongLanding from "@/components/SongLanding";
import { kasaShareMetadata, youtubeShareArt } from "@/utils/shareCard.mjs";
import { isYoutubeVideoId } from "@/utils/youtubeVideoId.mjs";

// The address a song share card's code opens: shows the song and plays it.
export async function generateMetadata({ params }) {
  const { id } = await params;
  if (!isYoutubeVideoId(id)) return {};
  return kasaShareMetadata({ title: "A song on HeyKasa", path: `/song/${id}`, image: youtubeShareArt(id), indexable: false });
}

export default async function SongPage({ params }) {
  const { id } = await params;
  if (!isYoutubeVideoId(id)) notFound();
  return <SongLanding key={id} id={id} />;
}
