/**
 * Animated Haanji delivery rider on a classic scooty wearing a red helmet,
 * carrying a cloth delivery box clearly labeled "haanji" on the back rack.
 * Pure SVG + CSS keyframes; decorative (`aria-hidden`) and zero horizontal overflow.
 */
export function ScootyRider() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none select-none relative mt-2 w-full overflow-x-clip border-t border-dashed border-line-strong/70 pt-1 pb-2"
    >
      {/* Subtle grounded road surface strip */}
      <div className="relative h-[116px] w-full overflow-hidden">
        <div className="absolute inset-x-0 bottom-[10px] h-[2px] bg-line-strong/60" />
        <div className="scooty-road absolute inset-x-0 bottom-[4px] h-[2px]" />

        <div className="scooty-ride absolute bottom-[10px] left-0 will-change-transform">
          <div className="scooty-bob w-[182px]">
            <svg
              viewBox="0 0 210 120"
              className="h-auto w-full overflow-visible drop-shadow-[0_6px_10px_rgba(31,25,21,0.12)]"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              <defs>
                <linearGradient id="scootyBody" x1="65" y1="60" x2="170" y2="105" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#fdf1dc" />
                  <stop offset="60%" stopColor="#f0d9ad" />
                  <stop offset="100%" stopColor="#d9b473" />
                </linearGradient>
                <linearGradient id="helmetRed" x1="100" y1="10" x2="138" y2="42" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#e55a3b" />
                  <stop offset="55%" stopColor="#c84b31" />
                  <stop offset="100%" stopColor="#942e1b" />
                </linearGradient>
                <linearGradient id="bagCloth" x1="14" y1="30" x2="86" y2="82" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#358f73" />
                  <stop offset="55%" stopColor="#2d6a4f" />
                  <stop offset="100%" stopColor="#1f4d39" />
                </linearGradient>
                <linearGradient id="headlightGlow" x1="168" y1="58" x2="215" y2="66" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#f9d976" stopOpacity="0.55" />
                  <stop offset="100%" stopColor="#f9d976" stopOpacity="0" />
                </linearGradient>
              </defs>

              {/* Soft warm headlight beam */}
              <path d="M168 58 L210 46 L210 80 L168 68 Z" fill="url(#headlightGlow)" />

              {/* Trailing speed / exhaust puffs */}
              <g className="scooty-puff" fill="#cdbfa9">
                <circle cx="16" cy="92" r="5" opacity="0.55" />
                <circle cx="4" cy="86" r="4" opacity="0.4" />
                <circle cx="-8" cy="92" r="3" opacity="0.28" />
              </g>

              {/* Rear luggage rack supporting the cloth food box */}
              <path
                d="M28 74 L92 74 L96 82"
                stroke="#6b5e52"
                strokeWidth="3.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />

              {/* Cloth food delivery box strapped on the back, named "haanji" */}
              <g>
                {/* Cloth bag shadow */}
                <rect x="20" y="34" width="60" height="42" rx="6" fill="url(#bagCloth)" stroke="#1b4332" strokeWidth="2" />
                {/* Stitched top flap */}
                <path
                  d="M20 44 L80 44 L80 39 C80 35.7 77.3 33 74 33 L26 33 C22.7 33 20 35.7 20 39 Z"
                  fill="#245842"
                  stroke="#1b4332"
                  strokeWidth="1.6"
                />
                {/* Top fabric carry handle */}
                <path d="M40 33 C40 26 60 26 60 33" stroke="#d98a1f" strokeWidth="3" strokeLinecap="round" />
                {/* Subtle cloth seam dashes */}
                <path d="M24 46 L76 46" stroke="#fdf1dc" strokeWidth="1" strokeDasharray="3 3" opacity="0.5" />
                {/* Buckle straps holding box onto rack */}
                <rect x="28" y="42" width="5" height="35" rx="1.5" fill="#d98a1f" />
                <rect x="67" y="42" width="5" height="35" rx="1.5" fill="#d98a1f" />
                <rect x="27" y="54" width="7" height="5" rx="1" fill="#1f1915" />
                <rect x="66" y="54" width="7" height="5" rx="1" fill="#1f1915" />
                {/* Printed project name on cloth bag */}
                <text
                  x="50"
                  y="65"
                  textAnchor="middle"
                  fill="#fbf7f0"
                  fontFamily="var(--font-display), Georgia, serif"
                  fontSize="13.5"
                  fontWeight="800"
                  letterSpacing="-0.02em"
                >
                  haanji
                </text>
              </g>

              {/* Rider body */}
              <g>
                {/* Back/seated leg in dark trousers */}
                <path
                  d="M98 66 L116 74 L126 94 L138 94"
                  stroke="#1f1915"
                  strokeWidth="10"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {/* Torso leaning forward slightly in saffron-cream jacket */}
                <path
                  d="M92 66 C94 46 106 40 120 44 L124 66 Z"
                  fill="#d98a1f"
                  stroke="#8f540c"
                  strokeWidth="1.6"
                />
                {/* Shoulder stripe / scarf flutter */}
                <path d="M98 46 C86 48 80 42 74 46" stroke="#c84b31" strokeWidth="4" strokeLinecap="round" />
                {/* Arm reaching forward to handlebar */}
                <path
                  d="M114 48 L138 56 L146 53"
                  stroke="#c48a5b"
                  strokeWidth="7.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {/* Jacket sleeve */}
                <path
                  d="M113 48 L128 53"
                  stroke="#d98a1f"
                  strokeWidth="8.5"
                  strokeLinecap="round"
                />
                {/* Neck & warm face profile */}
                <circle cx="118" cy="34" r="10" fill="#c48a5b" />
                {/* Smiling mouth & tiny eye */}
                <circle cx="123.5" cy="33" r="1.4" fill="#1f1915" />
                <path d="M122 37.5 Q125 39 126.5 37" stroke="#1f1915" strokeWidth="1.4" strokeLinecap="round" fill="none" />

                {/* Glossy RED Helmet */}
                <path
                  d="M104 35 C102 18 117 11 128 16 C135 20 137 28 134 35 L118 35 C115 30 112 31 112 36 Z"
                  fill="url(#helmetRed)"
                  stroke="#7a2414"
                  strokeWidth="1.7"
                />
                {/* Dark visor */}
                <path
                  d="M122 24 C128 24 134 26 135 31 L122 31 Z"
                  fill="#1f1915"
                  opacity="0.88"
                />
                {/* Glossy white helmet highlight */}
                <path
                  d="M110 21 C114 16 121 15 125 18"
                  stroke="white"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  opacity="0.65"
                />
                {/* Chin strap */}
                <path d="M113 35 L120 42" stroke="#1f1915" strokeWidth="1.8" strokeLinecap="round" />
              </g>

              {/* Classic curved Indian Scooty body */}
              <g>
                {/* Rear mudguard & sweeping body shell */}
                <path
                  d="M52 88 C56 72 74 68 96 68 L114 68 C118 76 124 88 136 88 L146 88 C146 72 150 58 162 56 C168 62 172 76 172 90 L134 96 L84 96 Z"
                  fill="url(#scootyBody)"
                  stroke="#8f540c"
                  strokeWidth="1.8"
                  strokeLinejoin="round"
                />
                {/* Tandoor-red accent stripe along rear cowling */}
                <path
                  d="M64 80 C76 75 90 75 104 77"
                  stroke="#c84b31"
                  strokeWidth="4"
                  strokeLinecap="round"
                />
                {/* Seat cushion */}
                <path
                  d="M78 68 C84 62 110 62 116 68 Z"
                  fill="#1f1915"
                />
                {/* Steering column & handlebar */}
                <path
                  d="M150 62 L144 48 L156 48"
                  stroke="#6b5e52"
                  strokeWidth="4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {/* Mirror */}
                <path d="M148 48 L145 38" stroke="#6b5e52" strokeWidth="2" strokeLinecap="round" />
                <ellipse cx="144" cy="36" rx="4" ry="2.8" fill="#e6f1eb" stroke="#6b5e52" strokeWidth="1.5" />
                {/* Round headlight */}
                <circle cx="166" cy="59" r="5" fill="#fffaf0" stroke="#8f540c" strokeWidth="1.8" />
                {/* Taillight */}
                <rect x="52" y="79" width="5" height="7" rx="2" fill="#c84b31" />
                {/* Exhaust pipe */}
                <path d="M40 94 L72 94" stroke="#6b5e52" strokeWidth="4.5" strokeLinecap="round" />
                {/* Footboard mat */}
                <path d="M114 91 L142 91" stroke="#1f1915" strokeWidth="3.5" strokeLinecap="round" />
              </g>

              {/* Spinning Rear Wheel */}
              <g className="scooty-wheel-rear">
                <circle cx="72" cy="96" r="15" fill="#1f1915" />
                <circle cx="72" cy="96" r="8.5" fill="#f3ebdd" stroke="#8f540c" strokeWidth="1.6" />
                <line x1="72" y1="87.5" x2="72" y2="104.5" stroke="#8f540c" strokeWidth="2" />
                <line x1="63.5" y1="96" x2="80.5" y2="96" stroke="#8f540c" strokeWidth="2" />
                <circle cx="72" cy="96" r="3" fill="#c84b31" />
              </g>

              {/* Spinning Front Wheel */}
              <g className="scooty-wheel-front">
                <circle cx="160" cy="96" r="15" fill="#1f1915" />
                <circle cx="160" cy="96" r="8.5" fill="#f3ebdd" stroke="#8f540c" strokeWidth="1.6" />
                <line x1="160" y1="87.5" x2="160" y2="104.5" stroke="#8f540c" strokeWidth="2" />
                <line x1="151.5" y1="96" x2="168.5" y2="96" stroke="#8f540c" strokeWidth="2" />
                <circle cx="160" cy="96" r="3" fill="#c84b31" />
              </g>
            </svg>
          </div>
        </div>
      </div>
    </div>
  );
}
