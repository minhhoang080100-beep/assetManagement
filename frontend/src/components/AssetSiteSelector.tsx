import { siteIds, siteNames, type AssetSite } from '../lib/assetSites';

interface Props {
  site: AssetSite | null;
  onChange: (site: AssetSite | null) => void;
  label: string;
}

export default function AssetSiteSelector({ site, onChange, label }: Props) {
  return <fieldset className="min-w-0">
    <legend className="mb-2 font-semibold">{label}</legend>
    <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
      {[...siteIds, null].map(id => (
        <button type="button" key={id ?? 'all'} aria-pressed={site === id} onClick={() => onChange(id)}
          className="inline-flex min-h-11 items-center justify-center rounded-md border px-4 py-2 text-sm font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground">
          {id ? siteNames[id] : 'Tất cả'}
        </button>
      ))}
    </div>
  </fieldset>;
}
