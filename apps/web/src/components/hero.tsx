import { AuthCard } from './auth-card';
import { FlyingGenie } from './flying-genie';
import { ScootyRider } from './scooty-rider';
import { Code, DietMark } from './ui';

/** Real dishes and prices from Royal Co 19 (R019), as the guard treats them for a peanut allergy. */
function SampleSlip() {
  return (
    <figure className="max-w-md -rotate-1 drop-shadow-md">
      <div className="slip rounded-t-xl px-5 pt-4">
        <p className="font-display text-lg font-bold">Royal Co 19</p>
        <ul className="mt-2 divide-y divide-dashed divide-line-strong border-y border-dashed border-line-strong text-[15px]">
          <li className="flex items-center gap-2 py-2">
            <DietMark vegType="veg" />
            <span className="flex-1">Veg Hakka Noodles <Code>D0451</Code></span>
            <span className="tabular-nums">₹286</span>
          </li>
          <li className="flex items-center gap-2 py-2">
            <DietMark vegType="veg" />
            <span className="flex-1">Schezwan Fried Rice <Code>D0453</Code></span>
            <span className="tabular-nums">₹228</span>
          </li>
          <li className="flex items-start gap-2 py-2">
            <span className="mt-0.5"><DietMark vegType="nonveg" /></span>
            <span className="flex-1">
              <s className="text-walnut">Kung Pao Chicken</s> <Code>D0454</Code>
              <span className="block text-sm font-medium text-chili">Blocked: has peanut, and you are allergic</span>
            </span>
          </li>
        </ul>
        <div className="flex items-end justify-between py-3">
          <p>
            <span className="block text-sm text-walnut">Total</span>
            <span className="font-display text-2xl font-bold">₹514</span>
          </p>
          <span
            lang="hi"
            aria-hidden
            className="animate-stamp rounded-md border-[3px] border-tandoor px-3 pt-1 font-stamp text-3xl leading-tight text-tandoor [animation-delay:500ms]"
          >
            हाँ जी
          </span>
        </div>
      </div>
      <figcaption className="sr-only">
        A sample order: two dishes, one blocked for a peanut allergy, stamped haan ji.
      </figcaption>
    </figure>
  );
}

export function Hero() {
  return (
    <main id="main" tabIndex={-1} className="overflow-x-clip">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-10 sm:px-6 lg:grid-cols-[1.22fr_1fr] lg:gap-12 lg:py-14">
        <div className="space-y-8">
          <div className="relative">
            <h1 className="font-display text-[2.65rem] leading-[1.06] font-black sm:text-[3.35rem]">
              <span className="hero-line">
                <span className="sm:whitespace-nowrap [animation-delay:60ms]">Nothing is ordered{' '}</span>
              </span>
              <span className="hero-line">
                <span className="[animation-delay:210ms]">until you say{' '}</span>
              </span>
              <span className="hero-line">
                <span className="text-tandoor [animation-delay:370ms]">haan ji.</span>
              </span>
            </h1>
            <p className="mt-5 max-w-xl text-lg leading-relaxed text-walnut">
              <span className="hero-sub-line [animation-delay:540ms]">
                Tell Haanji what you feel like eating, in English or Hinglish.{' '}
              </span>
              <span className="hero-sub-line [animation-delay:700ms]">
                It finds the dish, checks it against your diet, allergies and{' '}
              </span>
              <span className="hero-sub-line [animation-delay:860ms]">
                budget, and shows you the slip before placing anything.
              </span>
            </p>
          </div>
          <div className="flex flex-col items-start gap-6 sm:flex-row sm:items-center sm:gap-4">
            <div className="w-full max-w-md sm:flex-1">
              <SampleSlip />
            </div>
            <div className="self-center sm:shrink-0 sm:self-end lg:-ml-6">
              <FlyingGenie />
            </div>
          </div>
        </div>
        <AuthCard />
      </div>
      <div className="mx-auto max-w-6xl px-4 pb-8 sm:px-6">
        <ScootyRider />
      </div>
    </main>
  );
}
