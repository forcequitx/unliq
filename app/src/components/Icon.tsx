import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/ssr/ArrowClockwise";
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react/dist/ssr/ArrowCounterClockwise";
import { ArrowDownIcon } from "@phosphor-icons/react/dist/ssr/ArrowDown";
import { ArrowLeftIcon } from "@phosphor-icons/react/dist/ssr/ArrowLeft";
import { ArrowRightIcon } from "@phosphor-icons/react/dist/ssr/ArrowRight";
import { ArrowsDownUpIcon } from "@phosphor-icons/react/dist/ssr/ArrowsDownUp";
import { ArrowsLeftRightIcon } from "@phosphor-icons/react/dist/ssr/ArrowsLeftRight";
import { ArrowSquareOutIcon } from "@phosphor-icons/react/dist/ssr/ArrowSquareOut";
import { ArrowUpIcon } from "@phosphor-icons/react/dist/ssr/ArrowUp";
import { ArrowUUpLeftIcon } from "@phosphor-icons/react/dist/ssr/ArrowUUpLeft";
import { CalculatorIcon } from "@phosphor-icons/react/dist/ssr/Calculator";
import { CalendarBlankIcon } from "@phosphor-icons/react/dist/ssr/CalendarBlank";
import { CaretDownIcon } from "@phosphor-icons/react/dist/ssr/CaretDown";
import { ChartLineUpIcon } from "@phosphor-icons/react/dist/ssr/ChartLineUp";
import { CheckIcon } from "@phosphor-icons/react/dist/ssr/Check";
import { CheckCircleIcon } from "@phosphor-icons/react/dist/ssr/CheckCircle";
import { CircleIcon } from "@phosphor-icons/react/dist/ssr/Circle";
import { ClockCounterClockwiseIcon } from "@phosphor-icons/react/dist/ssr/ClockCounterClockwise";
import { CoinsIcon } from "@phosphor-icons/react/dist/ssr/Coins";
import { CopyIcon } from "@phosphor-icons/react/dist/ssr/Copy";
import { DownloadSimpleIcon } from "@phosphor-icons/react/dist/ssr/DownloadSimple";
import { EyeIcon } from "@phosphor-icons/react/dist/ssr/Eye";
import { FireIcon } from "@phosphor-icons/react/dist/ssr/Fire";
import { FlaskIcon } from "@phosphor-icons/react/dist/ssr/Flask";
import { GaugeIcon } from "@phosphor-icons/react/dist/ssr/Gauge";
import { HandCoinsIcon } from "@phosphor-icons/react/dist/ssr/HandCoins";
import { HourglassMediumIcon } from "@phosphor-icons/react/dist/ssr/HourglassMedium";
import { HouseIcon } from "@phosphor-icons/react/dist/ssr/House";
import { InfoIcon } from "@phosphor-icons/react/dist/ssr/Info";
import { LifebuoyIcon } from "@phosphor-icons/react/dist/ssr/Lifebuoy";
import { LightningIcon } from "@phosphor-icons/react/dist/ssr/Lightning";
import { ListBulletsIcon } from "@phosphor-icons/react/dist/ssr/ListBullets";
import { LockSimpleIcon } from "@phosphor-icons/react/dist/ssr/LockSimple";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/ssr/MagnifyingGlass";
import { MoonIcon } from "@phosphor-icons/react/dist/ssr/Moon";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/ssr/PencilSimple";
import { PercentIcon } from "@phosphor-icons/react/dist/ssr/Percent";
import { PlantIcon } from "@phosphor-icons/react/dist/ssr/Plant";
import { PlayIcon } from "@phosphor-icons/react/dist/ssr/Play";
import { ProhibitIcon } from "@phosphor-icons/react/dist/ssr/Prohibit";
import { PulseIcon } from "@phosphor-icons/react/dist/ssr/Pulse";
import { ReceiptIcon } from "@phosphor-icons/react/dist/ssr/Receipt";
import { ShieldCheckIcon } from "@phosphor-icons/react/dist/ssr/ShieldCheck";
import { SignOutIcon } from "@phosphor-icons/react/dist/ssr/SignOut";
import { SlidersHorizontalIcon } from "@phosphor-icons/react/dist/ssr/SlidersHorizontal";
import { SquaresFourIcon } from "@phosphor-icons/react/dist/ssr/SquaresFour";
import { SunIcon } from "@phosphor-icons/react/dist/ssr/Sun";
import { StackIcon } from "@phosphor-icons/react/dist/ssr/Stack";
import { TelegramLogoIcon } from "@phosphor-icons/react/dist/ssr/TelegramLogo";
import { TrendDownIcon } from "@phosphor-icons/react/dist/ssr/TrendDown";
import { TrendUpIcon } from "@phosphor-icons/react/dist/ssr/TrendUp";
import { WalletIcon } from "@phosphor-icons/react/dist/ssr/Wallet";
import { WarningIcon } from "@phosphor-icons/react/dist/ssr/Warning";
import { WarningCircleIcon } from "@phosphor-icons/react/dist/ssr/WarningCircle";
import { WarningOctagonIcon } from "@phosphor-icons/react/dist/ssr/WarningOctagon";
import { XIcon } from "@phosphor-icons/react/dist/ssr/X";
import type { IconWeight } from "@phosphor-icons/react/dist/lib/types";

/** The app's icons, all from Phosphor (the SSR build, so server and client components can both use them). */
const ICONS = {
  arrow: ArrowRightIcon,
  arrowDown: ArrowDownIcon,
  arrowLeft: ArrowLeftIcon,
  arrowUp: ArrowUpIcon,
  bolt: LightningIcon,
  calculator: CalculatorIcon,
  calendar: CalendarBlankIcon,
  caretDown: CaretDownIcon,
  chart: ChartLineUpIcon,
  check: CheckIcon,
  checkCircle: CheckCircleIcon,
  circle: CircleIcon,
  close: XIcon,
  coins: CoinsIcon,
  copy: CopyIcon,
  dashboard: SquaresFourIcon,
  danger: WarningOctagonIcon,
  download: DownloadSimpleIcon,
  edit: PencilSimpleIcon,
  error: WarningCircleIcon,
  external: ArrowSquareOutIcon,
  eye: EyeIcon,
  fire: FireIcon,
  flask: FlaskIcon,
  gauge: GaugeIcon,
  handCoins: HandCoinsIcon,
  history: ClockCounterClockwiseIcon,
  home: HouseIcon,
  hourglass: HourglassMediumIcon,
  info: InfoIcon,
  layers: StackIcon,
  lifebuoy: LifebuoyIcon,
  list: ListBulletsIcon,
  lock: LockSimpleIcon,
  moon: MoonIcon,
  percent: PercentIcon,
  plant: PlantIcon,
  play: PlayIcon,
  prohibit: ProhibitIcon,
  pulse: PulseIcon,
  receipt: ReceiptIcon,
  refresh: ArrowClockwiseIcon,
  restart: ArrowCounterClockwiseIcon,
  search: MagnifyingGlassIcon,
  shield: ShieldCheckIcon,
  signOut: SignOutIcon,
  sliders: SlidersHorizontalIcon,
  sun: SunIcon,
  swap: ArrowsLeftRightIcon,
  telegram: TelegramLogoIcon,
  transfer: ArrowsDownUpIcon,
  trendDown: TrendDownIcon,
  trendUp: TrendUpIcon,
  undo: ArrowUUpLeftIcon,
  wallet: WalletIcon,
  warning: WarningIcon,
} as const;

export type IconName = keyof typeof ICONS;

/** What an icon's colour says: safe or protected, a warning, danger, or neutral information. */
export type IconTone = "good" | "warn" | "bad" | "info";

/** One decorative icon in currentColor, hidden from assistive technology; the surrounding text or the control's label names it. */
export function Icon({ name, size = 22, weight = "regular" }: { name: IconName; size?: number; weight?: IconWeight }) {
  const Glyph = ICONS[name];
  return <Glyph size={size} weight={weight} aria-hidden focusable="false" />;
}

/** A two-tone icon on a tile tinted by its tone, so the colour carries the meaning. */
export function IconTile({ name, tone, size = 18 }: { name: IconName; tone: IconTone; size?: number }) {
  return (
    <span className="icon-tile" data-tone={tone}>
      <Icon name={name} size={size} weight="duotone" />
    </span>
  );
}
