import { Suspense } from "react";
import Friends from "@/components/Friends";

export const metadata = { title: "Friends | HeyKasa", robots: { index: false, follow: false } };
export default function FriendsPage() { return <Suspense><Friends /></Suspense>; }
