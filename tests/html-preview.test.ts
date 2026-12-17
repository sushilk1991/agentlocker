import { expect, it } from 'vitest';
import { stripStyles } from '../web/src/viewers/passive';

it('removes style, script, refresh and resource attributes before DOM sanitization', () => {
 const source = stripStyles(`
  <base href="https://tracker.invalid/"><meta http-equiv=refresh content="0;url=https://tracker.invalid">
  <style>@import "https://tracker.invalid";</style><script>alert(1)</script>
  <h1 onmouseover="attack()" style="color:red">A &amp; B</h1>
  <a href="javascript:attack()">Details</a><img src=x onerror=attack()>
  <iframe srcdoc="boom"></iframe><svg><image href="https://tracker.invalid"/></svg>
  <table><tr><td colspan="2">&lt;script&gt;</td></tr></table>`);
 expect(source).toContain('<h1>A &amp; B</h1>');
 expect(source).toContain('<a>Details</a>');
 expect(source).toContain('<td colspan="2">&lt;script&gt;</td>');
 expect(source).not.toMatch(/<script|<iframe|<style|tracker|href=|src=|style=|onerror|onmouseover|attack|refresh/i);
});
