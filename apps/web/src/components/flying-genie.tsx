/**
 * Bespoke animated Twiggy/Haanji genie that swoops in on landing carrying a
 * covered serving platter (cloche). Pure SVG + CSS keyframes so it renders
 * crisply at any DPR, respects `prefers-reduced-motion`, and adds zero JS weight.
 */
export function FlyingGenie() {
  return (
    <div
      aria-hidden="true"
      className="genie-stage pointer-events-none select-none relative flex items-center justify-center sm:pointer-events-auto"
    >
      <div className="genie-fly-in">
        <div className="genie-float group relative w-[210px] sm:w-[250px] lg:w-[270px]">
          {/* Warm saffron halo behind the genie */}
          <div className="absolute inset-6 -z-10 rounded-full bg-[radial-gradient(circle,rgba(217,138,31,0.28)_0%,rgba(200,75,49,0.12)_52%,transparent_75%)] blur-md" />

          <svg
            viewBox="0 0 320 260"
            className="h-auto w-full overflow-visible drop-shadow-[0_14px_24px_rgba(31,25,21,0.16)]"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <defs>
              {/* Genie body gradient matching Haanji's saffron/tandoor/deep-teal spice palette */}
              <linearGradient id="genieBody" x1="80" y1="60" x2="210" y2="210" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#358f73" />
                <stop offset="55%" stopColor="#2d6a4f" />
                <stop offset="100%" stopColor="#1b4332" />
              </linearGradient>

              <linearGradient id="genieSmoke" x1="120" y1="165" x2="290" y2="245" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#2d6a4f" />
                <stop offset="45%" stopColor="#52a88c" stopOpacity="0.85" />
                <stop offset="80%" stopColor="#d98a1f" stopOpacity="0.45" />
                <stop offset="100%" stopColor="#fdf1dc" stopOpacity="0" />
              </linearGradient>

              <linearGradient id="genieSkin" x1="115" y1="55" x2="175" y2="120" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#48a888" />
                <stop offset="100%" stopColor="#26634a" />
              </linearGradient>

              <linearGradient id="turbanGrad" x1="115" y1="22" x2="188" y2="75" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#e55a3b" />
                <stop offset="55%" stopColor="#c84b31" />
                <stop offset="100%" stopColor="#942e1b" />
              </linearGradient>

              <linearGradient id="goldGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#f9d976" />
                <stop offset="50%" stopColor="#d98a1f" />
                <stop offset="100%" stopColor="#a05d0d" />
              </linearGradient>

              <linearGradient id="clocheDome" x1="25" y1="68" x2="115" y2="132" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#fffaf0" />
                <stop offset="28%" stopColor="#f0e6d2" />
                <stop offset="68%" stopColor="#cbbca1" />
                <stop offset="100%" stopColor="#9c8a6e" />
              </linearGradient>

              <linearGradient id="platterGrad" x1="12" y1="128" x2="122" y2="144" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#f7e2a8" />
                <stop offset="50%" stopColor="#d98a1f" />
                <stop offset="100%" stopColor="#8f540c" />
              </linearGradient>

              <clipPath id="clocheClip">
                <path d="M24 128 C24 88 110 88 110 128 Z" />
              </clipPath>
            </defs>

            {/* Magic sparkles trailing behind */}
            <g className="genie-sparkle-1">
              <path d="M252 62 L255 70 L263 73 L255 76 L252 84 L249 76 L241 73 L249 70 Z" fill="#d98a1f" />
            </g>
            <g className="genie-sparkle-2">
              <path d="M216 32 L218 38 L224 40 L218 42 L216 48 L214 42 L208 40 L214 38 Z" fill="#c84b31" />
            </g>
            <g className="genie-sparkle-3">
              <circle cx="288" cy="116" r="4" fill="#f5c45e" />
              <circle cx="238" cy="108" r="2.8" fill="#d98a1f" />
              <circle cx="106" cy="56" r="3" fill="#e59a2e" />
            </g>

            {/* Swirling magic smoke tail sweeping out from behind */}
            <path
              className="genie-tail"
              d="M192 152 C214 166 238 178 248 202 C258 225 280 228 298 214 C284 240 250 245 224 232 C196 218 172 200 152 178 Z"
              fill="url(#genieSmoke)"
            />
            <path
              d="M216 184 C236 196 254 210 278 210"
              stroke="#f9d976"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeOpacity="0.65"
              strokeDasharray="6 8"
            />

            {/* Tiny golden brass magic lamp riding the end of the smoke */}
            <g transform="translate(274 202) rotate(-14)">
              <ellipse cx="14" cy="16" rx="14" ry="6" fill="url(#goldGrad)" />
              <path d="M2 14 C-5 8 -8 6 -10 10 C-6 11 -3 14 2 16 Z" fill="#d98a1f" />
              <path d="M26 14 C33 11 35 18 27 19" stroke="#d98a1f" strokeWidth="2.5" strokeLinecap="round" />
              <path d="M10 10 C12 4 16 4 18 10 Z" fill="#f9d976" />
              <circle cx="14" cy="5" r="2.2" fill="#a05d0d" />
            </g>

            {/* Flowing saffron cape/scarf */}
            <path
              className="genie-scarf"
              d="M170 108 C206 106 228 118 244 138 C222 142 198 138 178 128 Z"
              fill="#d98a1f"
            />
            <path
              d="M174 116 C202 118 220 124 236 136"
              stroke="#fbeae5"
              strokeWidth="2"
              strokeOpacity="0.7"
              strokeLinecap="round"
            />

            {/* Genie torso (broad heroic chest tapering to swirling waist) */}
            <path
              d="M126 112 C126 100 184 96 196 118 C206 136 198 158 184 172 C170 186 154 190 144 174 C132 154 126 132 126 112 Z"
              fill="url(#genieBody)"
              stroke="#1b4332"
              strokeWidth="2"
            />
            {/* Royal vest / embroidered chest trim */}
            <path
              d="M138 110 C150 132 172 134 186 116 L192 126 C176 146 148 144 133 122 Z"
              fill="#c84b31"
              opacity="0.92"
            />
            {/* Gold waist sash */}
            <path
              d="M138 164 C156 178 178 176 194 162 L188 178 C170 190 150 190 139 178 Z"
              fill="url(#goldGrad)"
            />
            <circle cx="164" cy="176" r="5" fill="#c84b31" stroke="#f9d976" strokeWidth="1.8" />

            {/* Back arm tucked cheerfully on hip */}
            <path
              d="M188 118 C210 124 218 148 202 162 C196 168 186 168 182 162"
              stroke="url(#genieSkin)"
              strokeWidth="18"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="187" cy="159" r="5.5" fill="none" stroke="url(#goldGrad)" strokeWidth="4" />

            {/* Front outstretched arm carrying the covered platter */}
            <path
              d="M136 116 C116 124 102 138 88 142 C80 144 74 142 68 140"
              stroke="url(#genieSkin)"
              strokeWidth="18"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Golden wristband */}
            <ellipse cx="90" cy="141" rx="6" ry="9" transform="rotate(-14 90 141)" fill="url(#goldGrad)" />
            {/* Serving hand under platter */}
            <path
              d="M52 138 C56 146 72 148 84 143 C86 138 82 134 74 135 L58 135 Z"
              fill="#48a888"
              stroke="#1b4332"
              strokeWidth="1.5"
            />

            {/* Expressive Head */}
            <g transform="translate(0 -2)">
              {/* Earrings */}
              <circle cx="129" cy="86" r="4.5" fill="none" stroke="url(#goldGrad)" strokeWidth="2.4" />
              <circle cx="187" cy="84" r="4.5" fill="none" stroke="url(#goldGrad)" strokeWidth="2.4" />
              {/* Ears */}
              <ellipse cx="129" cy="80" rx="5.5" ry="7.5" fill="#2d6a4f" stroke="#1b4332" strokeWidth="1.4" />
              <ellipse cx="187" cy="78" rx="5.5" ry="7.5" fill="#2d6a4f" stroke="#1b4332" strokeWidth="1.4" />
              {/* Face */}
              <ellipse cx="158" cy="78" rx="28" ry="29" fill="url(#genieSkin)" stroke="#1b4332" strokeWidth="2" />
              {/* Warm cheek blushes */}
              <ellipse cx="141" cy="84" rx="5.5" ry="3.2" fill="#e57a5b" opacity="0.45" />
              <ellipse cx="174" cy="83" rx="5.5" ry="3.2" fill="#e57a5b" opacity="0.45" />
              {/* Eyebrows */}
              <path d="M139 67 Q146 61 153 66" stroke="#1b4332" strokeWidth="2.8" strokeLinecap="round" />
              <path d="M161 65 Q168 60 175 65" stroke="#1b4332" strokeWidth="2.8" strokeLinecap="round" />
              {/* Friendly eyes with tiny sparkle */}
              <circle cx="146" cy="75" r="3.8" fill="#1f1915" />
              <circle cx="144.8" cy="73.6" r="1.4" fill="#fffaf0" />
              <circle cx="168" cy="74" r="3.8" fill="#1f1915" />
              <circle cx="166.8" cy="72.6" r="1.4" fill="#fffaf0" />
              {/* Warm smile */}
              <path d="M148 88 Q158 96 168 87" stroke="#1f1915" strokeWidth="2.6" strokeLinecap="round" fill="none" />
              <path d="M150 89 Q158 94 166 88" fill="#fffaf0" />
              {/* Curly goatee */}
              <path d="M155 103 C156 111 163 111 162 103" stroke="#1b4332" strokeWidth="3.2" strokeLinecap="round" fill="none" />

              {/* Royal Indian Turban */}
              <path
                d="M126 62 C122 36 144 22 162 24 C182 26 196 42 190 62 C174 56 144 56 126 62 Z"
                fill="url(#turbanGrad)"
                stroke="#7a2414"
                strokeWidth="1.8"
              />
              {/* Turban wrap folds */}
              <path d="M130 50 C148 38 172 38 188 50" stroke="#f28466" strokeWidth="2.2" strokeOpacity="0.65" strokeLinecap="round" />
              <path d="M134 38 C150 30 168 30 182 40" stroke="#7a2414" strokeWidth="1.6" strokeOpacity="0.45" strokeLinecap="round" />
              {/* Saffron plume feather */}
              <path
                d="M157 26 C152 10 164 4 172 10 C166 16 163 22 161 28 Z"
                fill="#fdf1dc"
                stroke="#d98a1f"
                strokeWidth="1.4"
              />
              {/* Golden turban jewel */}
              <ellipse cx="158" cy="49" rx="6.5" ry="8.5" fill="url(#goldGrad)" stroke="#7a2414" strokeWidth="1.4" />
              <ellipse cx="158" cy="49" rx="3.2" ry="4.8" fill="#2d6a4f" />
            </g>

            {/* === COVERED FOOD PLATTER (CLOCHE) IN HAND === */}
            <g className="genie-platter">
              {/* Subtle warm aroma steam escaping gently from beneath the cover */}
              <g className="genie-steam" stroke="#c84b31" strokeWidth="2.2" strokeLinecap="round" fill="none">
                <path d="M40 84 C36 74 44 68 40 58" opacity="0.55" />
                <path d="M68 74 C64 62 74 56 68 46" opacity="0.7" />
                <path d="M94 84 C98 74 90 68 94 58" opacity="0.5" />
              </g>

              {/* Soft glowing aroma aura visible when hovering the genie */}
              <ellipse
                cx="67"
                cy="126"
                rx="38"
                ry="8"
                fill="#f59e0b"
                className="opacity-0 transition-opacity duration-300 group-hover:opacity-65"
              />

              {/* Domed food cover (lifts slightly on hover to tease the dish!) */}
              <g className="origin-[67px_126px] transition-transform duration-500 ease-out group-hover:-translate-y-4 group-hover:-rotate-6">
                {/* Golden crown handle knob */}
                <circle cx="67" cy="84" r="6.5" fill="url(#goldGrad)" stroke="#8f540c" strokeWidth="1.4" />
                <rect x="63" y="88" width="8" height="6" rx="2" fill="#d98a1f" />

                {/* Metallic dome body */}
                <path
                  d="M24 128 C24 88 110 88 110 128 Z"
                  fill="url(#clocheDome)"
                  stroke="#6b5e52"
                  strokeWidth="2"
                />
                {/* Shimmer glint swept across dome */}
                <g clipPath="url(#clocheClip)">
                  <rect
                    className="genie-shimmer"
                    x="10"
                    y="80"
                    width="18"
                    height="60"
                    transform="skewX(-22)"
                    fill="white"
                    opacity="0.55"
                  />
                </g>
                {/* Decorative engraved rim */}
                <path d="M22 128 L112 128" stroke="url(#goldGrad)" strokeWidth="4" strokeLinecap="round" />
                {/* Highlight arc */}
                <path
                  d="M39 116 C42 103 52 96 60 95"
                  stroke="white"
                  strokeWidth="3.5"
                  strokeLinecap="round"
                  opacity="0.7"
                />
              </g>

              {/* Golden serving platter base (stays steady in hand) */}
              <path
                d="M12 129 L122 129 C116 138 100 142 67 142 C34 142 18 138 12 129 Z"
                fill="url(#platterGrad)"
                stroke="#7a4608"
                strokeWidth="1.8"
              />
              <ellipse cx="67" cy="129" rx="55" ry="4.5" fill="#f9d976" opacity="0.6" />
            </g>
          </svg>
        </div>
      </div>
    </div>
  );
}
