export function LiquidBackdrop() {
  return (
    <div className="liquid-backdrop" aria-hidden="true">
      <div className="liquid-mesh-base" />

      {/* Sweeping primary Light Sea Green & Frozen Water 3D folded liquid sculpture */}
      <svg
        className="liquid-sculpture liquid-ribbon-aqua"
        viewBox="0 0 1600 1000"
        preserveAspectRatio="xMidYMid slice"
        fill="none"
      >
        <defs>
          <linearGradient id="lg-aqua-main" x1="6%" y1="0%" x2="92%" y2="82%">
            <stop offset="0%" stopColor="#CBF3F0" stopOpacity="0.96" />
            <stop offset="30%" stopColor="#2EC4B6" stopOpacity="0.95" />
            <stop offset="66%" stopColor="#0E857B" stopOpacity="0.82" />
            <stop offset="100%" stopColor="#CBF3F0" stopOpacity="0.22" />
          </linearGradient>
          <linearGradient id="lg-aqua-fold" x1="85%" y1="4%" x2="22%" y2="92%">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.86" />
            <stop offset="28%" stopColor="#CBF3F0" stopOpacity="0.72" />
            <stop offset="68%" stopColor="#2EC4B6" stopOpacity="0.68" />
            <stop offset="100%" stopColor="#0E857B" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="lg-aqua-ridge" x1="15%" y1="20%" x2="88%" y2="70%">
            <stop offset="0%" stopColor="#0E857B" stopOpacity="0.45" />
            <stop offset="50%" stopColor="#2EC4B6" stopOpacity="0.62" />
            <stop offset="100%" stopColor="#CBF3F0" stopOpacity="0.15" />
          </linearGradient>
          <linearGradient id="lg-specular-rim" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.95" />
            <stop offset="50%" stopColor="#CBF3F0" stopOpacity="0.78" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.18" />
          </linearGradient>
        </defs>

        <path
          d="M-140 180 C 190 -50, 560 30, 840 310 C 1100 565, 1320 560, 1700 320 L 1700 -140 L -140 -140 Z"
          fill="url(#lg-aqua-main)"
        />
        <path
          d="M360 -90 C 660 60, 800 330, 1030 455 C 1260 580, 1480 440, 1680 90 C 1510 -90, 920 -130, 360 -90 Z"
          fill="url(#lg-aqua-fold)"
        />
        <path
          d="M-80 410 C 210 210, 480 280, 740 500 C 980 700, 1290 660, 1640 460 L 1640 820 L -80 820 Z"
          fill="url(#lg-aqua-ridge)"
        />
        <path
          d="M-60 220 C 220 85, 530 165, 775 415 C 990 635, 1280 635, 1625 410"
          stroke="url(#lg-specular-rim)"
          strokeWidth="4.5"
          strokeLinecap="round"
        />
        <path
          d="M490 -40 C 745 140, 840 355, 1055 478 C 1225 574, 1430 480, 1615 180"
          stroke="#FFFFFF"
          strokeOpacity="0.78"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      </svg>

      {/* Positioned luminous Amber Glow & Honey Bronze 3D folded wave */}
      <svg
        className="liquid-sculpture liquid-ribbon-amber"
        viewBox="0 0 1200 800"
        preserveAspectRatio="xMidYMid slice"
        fill="none"
      >
        <defs>
          <radialGradient id="lg-amber-core" cx="46%" cy="54%" r="54%">
            <stop offset="0%" stopColor="#FFBF69" stopOpacity="0.98" />
            <stop offset="44%" stopColor="#FF9F1C" stopOpacity="0.92" />
            <stop offset="78%" stopColor="#FFBF69" stopOpacity="0.38" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="lg-amber-inner" x1="25%" y1="78%" x2="78%" y2="25%">
            <stop offset="0%" stopColor="#FF9F1C" stopOpacity="0.88" />
            <stop offset="55%" stopColor="#FFBF69" stopOpacity="0.72" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.35" />
          </linearGradient>
          <linearGradient id="lg-amber-rim" x1="15%" y1="80%" x2="85%" y2="20%">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.92" />
            <stop offset="48%" stopColor="#FFBF69" stopOpacity="0.82" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
          </linearGradient>
        </defs>

        <path
          d="M210 770 C 175 495, 345 315, 575 330 C 785 344, 865 550, 755 790 Z"
          fill="url(#lg-amber-core)"
        />
        <path
          d="M310 755 C 295 545, 425 405, 595 420 C 735 432, 785 570, 705 765 Z"
          fill="url(#lg-amber-inner)"
        />
        <path
          d="M265 750 C 245 520, 385 370, 575 385 C 735 398, 795 555, 715 760"
          stroke="url(#lg-amber-rim)"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
      </svg>

      {/* Floating translucent frozen-water refraction orbs */}
      <div className="liquid-orb liquid-orb-ice" />
      <div className="liquid-orb liquid-orb-teal" />
      <div className="liquid-orb liquid-orb-amber" />
      <div className="liquid-veil" />
    </div>
  );
}
