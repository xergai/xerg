// next/dynamic for the CLI's viewer, which has no Next.js: the same call, client-side only, with React.lazy.
import { lazy, Suspense, type ComponentType, type ReactNode } from "react";

export default function dynamic<P extends object>(load: () => Promise<ComponentType<P>>, opts: { loading?: () => ReactNode; ssr?: boolean } = {}) {
  const Lazy = lazy(async () => ({ default: await load() }));
  const Loading = opts.loading;
  return function Dynamic(props: P) {
    return (
      <Suspense fallback={Loading ? <Loading /> : null}>
        <Lazy {...props} />
      </Suspense>
    );
  };
}
