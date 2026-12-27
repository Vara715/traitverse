// The menu is decorative SVG. No simulation clock, worker or random stream is created here.
function Tree({ x, y, scale = 1 }: { x: number; y: number; scale?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <ellipse cx="6" cy="3" rx="28" ry="11" fill="#244b46" opacity=".22" />
      <path d="M-6 0v-26H6V0Q0 5-6 0" fill="#ad6447" stroke="#473f43" strokeWidth="3" />
      <path d="M-3-85Q0-90 4-85L31-35Q40-15 0-13Q-40-15-31-35Z" fill="#16896d" stroke="#165052" strokeWidth="4" />
      <path d="M-3-85Q0-90 4-85L24-50Q33-35 0-34Q-33-35-24-50Z" fill="#48c97c" stroke="#165052" strokeWidth="4" />
      <path d="M-2-80-18-51Q-20-44-9-46L1-77Q1-82-2-80" fill="#acdf6b" />
    </g>
  )
}

function Runner({ x, y, color, delay }: { x: number; y: number; color: string; delay: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <ellipse cy="19" rx="24" ry="8" fill="#472d3f" opacity=".2" />
      <g className="island-runner" style={{ animationDelay: `${delay}s` }}>
        <circle r="23" fill={color} stroke="#173d47" strokeWidth="4" />
        <path d="M-21 0Q0 30 21 0Q19 21 0 21T-21 0" fill="#193b60" opacity=".23" />
        <path d="M-14-9q3-6 10-6" fill="none" stroke="white" opacity=".78" strokeLinecap="round" strokeWidth="5" />
        <g fill="#172f44">
          <ellipse cx="0" cy="-1" rx="2.8" ry="5" /><ellipse cx="12" cy="-1" rx="2.8" ry="5" />
        </g>
      </g>
    </g>
  )
}

const coast = 'M85 235Q50 196 120 161Q144 108 242 117Q300 73 365 99Q416 51 477 96Q566 85 602 147Q676 156 666 230Q708 292 639 319Q651 386 564 404Q523 461 436 431Q372 485 304 453Q249 491 175 439Q87 441 74 375Q13 343 55 291Q20 252 85 235Z'
const course = 'M128 352C220 402 267 314 184 278S140 174 234 181S266 287 358 266S469 351 549 324S627 255 551 228S437 222 505 151'

export function Island() {
  return (
    <svg className="home-island" aria-hidden="true" viewBox="0 0 732 535" strokeLinejoin="round" strokeLinecap="round">
      <defs>
        <linearGradient id="turf" x2="0" y2="1">
          <stop stopColor="#cbec78" /><stop offset="1" stopColor="#7dd877" />
        </linearGradient>
        <pattern id="finish-checks" width="24" height="24" patternUnits="userSpaceOnUse">
          <rect width="24" height="24" fill="#fffbe6" /><path d="M0 0h12v12H0zM12 12h12v12H12z" fill="#213c4b" />
        </pattern>
        <clipPath id="coast"><path d={coast} /></clipPath>
      </defs>
      <path d={coast} transform="translate(0 34)" fill="#2bb4bc" stroke="#e8fff2" strokeWidth="17" opacity=".8" />
      <path d={coast} transform="translate(0 22)" fill="#c3804d" stroke="#194e51" strokeWidth="7" />
      <path d={coast} transform="translate(0 12)" fill="#f7be68" stroke="#f7be68" strokeWidth="4" />
      <path d={coast} fill="url(#turf)" stroke="#216052" strokeWidth="6" />
      <g clipPath="url(#coast)">
        <path d="M365 55Q292 176 361 209T342 368T396 511" fill="none" stroke="#69bf68" strokeWidth="89" />
        <path d="M365 55Q292 176 361 209T342 368T396 511" fill="none" stroke="#fef3af" strokeWidth="76" />
        <path d="M365 55Q292 176 361 209T342 368T396 511" fill="none" stroke="#43ced3" strokeWidth="63" />
        <path d="M349 125l-13 3m35 253 10-2m-36 12h12m-9-233 12-1m8 50 14 5m-15 206h10" stroke="#c3fff5" strokeWidth="5" />
        <path d={course} stroke="#91b961" strokeWidth="69" fill="none" />
        <path d={course} stroke="#ffe19b" strokeWidth="61" fill="none" />
        <path d={course} stroke="#fff6cd" strokeWidth="5" strokeDasharray="9 17" fill="none" />
        {Array.from({ length: 8 }, (_, i) => (
          <rect key={i} x={326 + i * 14} y={231 + i % 2 * 3} width="14" height="66" rx="3" stroke="#724a40" strokeWidth="3" fill={i % 2 ? '#ec995c' : '#fdb970'} />
        ))}
        <path d="M322 237h120m-120 54h120" stroke="#663f39" strokeWidth="6" />
        {Array.from({ length: 47 }, (_, i) => (
          <path key={i} d="M-4-4l4 4 3-6" transform={`translate(${70 + i * 113 % 575} ${110 + i * 67 % 340})`} stroke="#197458" strokeWidth="3" fill="none" opacity=".28" />
        ))}
      </g>
      <Tree x={152} y={167} scale={1.14} /><Tree x={201} y={140} scale={0.84} />
      <Tree x={291} y={147} scale={0.6} /><Tree x={419} y={151} />
      <Tree x={610} y={206} scale={1.18} /><Tree x={652} y={225} scale={0.68} />
      <Tree x={88} y={296} scale={0.86} />
      <g transform="translate(470 150) rotate(-5)" stroke="#193e49" strokeWidth="5">
        <path d="M0 0v-78m78 78v-78" strokeWidth="9" />
        <rect y="-72" width="78" height="30" fill="url(#finish-checks)" rx="3" />
        <path d="M0-80v-27l31 11-31 11" fill="#ff6258" />
        <path d="M-6 0H6m66 0h12" strokeWidth="9" />
      </g>
      <g stroke="#184452" strokeWidth="4" fill="#ff9271">
        <path d="M254 336v-55m-12 3h30l13 12-13 12h-30Z" />
        <path d="M257 291l6 5-6 5" stroke="#fff1d4" fill="none" />
      </g>
      <Runner x={136} y={344} color="#ab8aff" delay={-0.45} />
      <Runner x={185} y={266} color="#ff9874" delay={-0.8} />
      <Runner x={242} y={173} color="#ffca3f" delay={-1.5} />
      <Runner x={372} y={253} color="#fe6b80" delay={-1.1} />
      <Runner x={526} y={321} color="#57b9ff" delay={-1.7} />
      <Runner x={536} y={212} color="#69e9b0" delay={-0.2} />
      <Tree x={128} y={426} scale={0.78} /><Tree x={178} y={439} />
      <Tree x={278} y={431} scale={0.66} /><Tree x={448} y={408} scale={0.93} />
      <Tree x={589} y={390} scale={0.72} />
      <g fill="#fff7b1" stroke="#df9630" strokeWidth="2">
        <path d="M291 190l6 13 12 6-12 6-6 13-6-13-12-6 12-6Z" />
        <path d="M446 235l6 13 12 6-12 6-6 13-6-13-12-6 12-6Z" />
      </g>
      <g stroke="#f0fffc" strokeWidth="6" fill="none">
        <path d="M45 152q7 6 14 0t14 0m528 304q7 6 14 0t14 0M59 444q7 6 14 0t14 0M670 119q7 6 14 0t14 0" />
      </g>
    </svg>
  )
}
