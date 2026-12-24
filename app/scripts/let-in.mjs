// For checks with two new laptops in a room: whoever is asked lets the other one in (src/ui/screens/Door.tsx),
// as the person there would. Give it to page.addInitScript or context.addInitScript.
export function letIn() {
  const press = () => document.querySelector('[data-let-in]')?.click();
  new MutationObserver(press).observe(document, { childList: true, subtree: true });
}
