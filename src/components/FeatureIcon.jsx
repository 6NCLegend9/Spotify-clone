// The HeyKasa feature logos from public/brand/features, drawn in the current
// text colour (as a mask) so they sit beside lucide icons.
export default function FeatureIcon({ name, size = "1em", className = "", ...props }) {
  const url = `url(/brand/features/${name}.svg)`;
  return <span {...props} className={`inline-block shrink-0 bg-current ${className}`}
    style={{ width: size, height: size, WebkitMask: `${url} center / contain no-repeat`, mask: `${url} center / contain no-repeat` }} />;
}

// Lucide-style component for each feature, for icon lists that take a component.
export const mixIcon = (props) => <FeatureIcon name="kasa-mix" size={24} {...props} />;
export const friendsIcon = (props) => <FeatureIcon name="friends" size={24} {...props} />;
export const yearIcon = (props) => <FeatureIcon name="your-year" size={24} {...props} />;
