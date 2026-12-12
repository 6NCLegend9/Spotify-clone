"use client";

import { useParams, useSearchParams } from "next/navigation";
import ArtistProfile from "@/components/ArtistProfile";
import EmptyState from "@/components/EmptyState";
import { ARTIST_ID_PATTERN } from "@/utils/artistNavigation.mjs";

export default function ArtistPage() {
  const params = useParams();
  const searchParams = useSearchParams();
  const artistId = typeof params?.artistId === "string" ? params.artistId : "";
  const initialName = searchParams.get("name")?.trim() || "";

  if (!ARTIST_ID_PATTERN.test(artistId)) {
    return (
      <div className="page text-gray-200">
        <EmptyState
          eyebrow="Artist"
          title="This artist page is unavailable"
          message="Search for the artist to open their songs in HeyKasa."
          href="/"
          actionLabel="Back to Home"
        />
      </div>
    );
  }

  return <ArtistProfile artistId={artistId} initialName={initialName} />;
}
