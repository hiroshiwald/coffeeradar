import { useState } from "react";
import { FeedSource } from "@/lib/types";

export interface EditedSource {
  name: string;
  url: string;
  website: string;
}

interface EditSourceFormProps {
  source: FeedSource;
  busy: boolean;
  onSave: (edited: EditedSource) => Promise<boolean>;
  onClose: () => void;
}

// Changes a listing's name, feed URL and website in place. It stays open when
// the server refuses the change, so the owner can correct it.
export function EditSourceForm({ source, busy, onSave, onClose }: EditSourceFormProps) {
  const [name, setName] = useState(source.name);
  const [url, setUrl] = useState(source.url);
  const [website, setWebsite] = useState(source.website);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const saved = await onSave({ name, url, website });
    if (saved) onClose();
  }

  // The fields are filled in, so a placeholder would never show: each has a visible label.
  const label = "flex flex-col gap-1 text-xs text-gray-500 dark:text-gray-400";
  const input = "px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-sm text-gray-900 dark:text-gray-100";
  return (
    <form onSubmit={handleSubmit} aria-label={`Edit ${source.name}`} className="flex flex-col lg:flex-row lg:items-end gap-3 px-4 pb-3">
      <label className={`flex-1 ${label}`}>
        Roaster name
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} className={input} required />
      </label>
      <label className={`flex-[2] ${label}`}>
        Feed URL
        <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} className={input} required />
      </label>
      <label className={`flex-1 ${label}`}>
        Website (optional)
        <input type="url" value={website} onChange={(e) => setWebsite(e.target.value)} className={input} />
      </label>
      <div className="flex gap-3">
        <button type="submit" disabled={busy} className="px-4 py-2 rounded-lg bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 text-sm disabled:opacity-50">Save</button>
        <button type="button" onClick={onClose} className="px-4 py-2 text-sm text-gray-500 hover:text-gray-700 dark:hover:text-gray-300">Cancel</button>
      </div>
    </form>
  );
}
