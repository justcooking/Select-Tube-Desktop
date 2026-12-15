import React, { useState } from "react";
import { Play } from "lucide-react";

const REMOTE_ANDROID_LOGO =
  "https://raw.githubusercontent.com/justcooking/Select-Tube/main/docs/assets/icon.png";

interface BrandLogoProps {
  size?: number;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({ size = 22 }) => {
  const [srcIndex, setSrcIndex] = useState(0);
  const sources = ["/logo.png", REMOTE_ANDROID_LOGO];

  if (srcIndex >= sources.length) {
    return (
      <div
        className="brand-mark"
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <Play size={Math.max(10, Math.round(size * 0.45))} fill="currentColor" />
      </div>
    );
  }

  return (
    <img
      src={sources[srcIndex]}
      alt="SelectTube"
      width={size}
      height={size}
      className="brand-logo-img"
      referrerPolicy="no-referrer"
      draggable={false}
      onError={() => setSrcIndex((i) => i + 1)}
    />
  );
};
