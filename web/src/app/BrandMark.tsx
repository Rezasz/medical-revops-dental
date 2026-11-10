/**
 * The Medical RevOps "MR" mark from the brand kit: web/public/brand/mr-mark-256.png, the kit's 1024 px gradient
 * mark scaled down. Decorative (the product name stands beside it), so no alt text. 256 px stays sharp at 2x on the
 * largest use (the 56 px login mark).
 */
export function BrandMark({ size = 32 }: { size?: number }) {
  return <img className="brand-mark" src="/brand/mr-mark-256.png" width={size} height={size} alt="" decoding="async" />;
}
