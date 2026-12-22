// Which interface the page shows. T25 swaps the default by changing this one constant.
export const DESIGNED_UI_DEFAULT = false;

/** `?ui=1` shows the designed app, `?dev=1` the dev panels; without either, the default. */
export function useDesignedUi(search: string, byDefault: boolean = DESIGNED_UI_DEFAULT): boolean {
  const params = new URLSearchParams(search);
  if (params.get('dev') === '1') return false;
  return params.get('ui') === '1' || byDefault;
}
