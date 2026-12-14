import { initials } from "@/lib/workOrdersDayCore";
import AvatarPhoto from "./AvatarPhoto";
import styles from "./ui.module.css";

const PALETTE = ["#0157b6", "#237957", "#a66308", "#8c40b8", "#ad3c42", "#01336a"];

function colorFor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(hash) % PALETTE.length] ?? "#0157b6";
}

/** A technician's initials in their color, or their photo ringed in it. */
export default function Avatar({ name, size = 27, color, photoUrl = null }: { name: string; size?: number; color?: string; photoUrl?: string | null }) {
  const background = color ?? colorFor(name);
  return (
    <span
      className={styles.avatar}
      style={{ width: size, height: size, fontSize: size * 0.36, background, ...(photoUrl === null ? {} : { boxShadow: `0 0 0 2px ${background}` }) }}
    >
      <AvatarPhoto src={photoUrl} fallback={initials(name)} />
    </span>
  );
}
