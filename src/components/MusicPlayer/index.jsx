"use client";
import React, { useEffect } from "react";
import { useSelector, useDispatch } from "react-redux";
import { setFullScreen } from "../../redux/features/playerSlice";
import YouTubePlayer from "./YouTubePlayer";

const MusicPlayer = () => {
  const { fullScreen, youtubeVideo } = useSelector((state) => state.player);
  const { dataSaver, audioOnly } = useSelector((state) => state.settings);
  const compactPlayback = audioOnly || dataSaver;
  const dispatch = useDispatch();

  // off scroll when full screen
  useEffect(() => {
    document.documentElement.style.overflow = fullScreen ? "hidden" : "";

    return () => {
      document.documentElement.style.overflow = "";
    };
  }, [fullScreen]);

  useEffect(() => {
    if (compactPlayback) dispatch(setFullScreen(false));
  }, [compactPlayback, dispatch]);

  if (!youtubeVideo?.id) return null;

  return (
    <div
      className={`player-dock hideScrollBar flex flex-col ${
        fullScreen && !compactPlayback
          ? "player-dock--full items-stretch p-0 overflow-hidden"
          : "items-center min-[1180px]:items-stretch w-full"
      }`}
      role="region"
      aria-label="Now playing"
    >
      <YouTubePlayer />
    </div>
  );
};

export default MusicPlayer;
