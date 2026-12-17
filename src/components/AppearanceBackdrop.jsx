"use client";

import { useSelector } from "react-redux";
import { selectEffectiveAppearance } from "@/redux/features/appearanceSlice";

export default function AppearanceBackdrop() {
  const appearance = useSelector(selectEffectiveAppearance);
  const profile = appearance?.activeProfile;
  const background = profile?.background;
  const imageUrl = appearance?.backgroundUrl || "";

  if (!imageUrl) return null;

  return (
    <div className="appearance-backdrop" aria-hidden="true">
      <div
        className="appearance-backdrop__image"
        style={{
          backgroundImage: `url(${JSON.stringify(imageUrl)})`,
          backgroundPosition: `${background?.positionX ?? 50}% ${background?.positionY ?? 50}%`,
          filter: `blur(${background?.blur ?? 0}px)`,
          transform: `scale(${background?.zoom ?? 1})`,
        }}
      />
      <div
        className="appearance-backdrop__shade"
        style={{ backgroundColor: `rgba(7,19,40, ${background?.darkness ?? 0.58})` }}
      />
    </div>
  );
}
