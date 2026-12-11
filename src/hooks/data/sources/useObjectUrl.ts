import { useEffect, useState } from 'react';

/** An URL belongs to one mounted consumer, never to the data cache. */
const useObjectUrl = (blob: Blob | null | undefined) => {
  const [resource, setResource] = useState<{ blob: Blob; url: string; active: boolean } | null>(
    null,
  );

  useEffect(() => {
    if (blob == null) return;
    const url = URL.createObjectURL(blob);
    const next = { blob, url, active: true };
    // URL creation is a browser side effect; it must not run during render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setResource(next);
    return () => {
      next.active = false;
      URL.revokeObjectURL(url);
    };
  }, [blob]);

  return resource !== null && resource.blob === blob && resource.active ? resource.url : null;
};

export default useObjectUrl;
