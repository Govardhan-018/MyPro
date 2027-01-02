// @vitest-environment jsdom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {describe,it,expect,vi} from 'vitest';
const state=vi.hoisted(()=>({connection:'offline'}));
vi.mock('../../lib/networkStatus',()=>({useConnectionStatus:()=>state.connection}));
vi.mock('../../lib/outbox',()=>({outbox:{status:()=>({pending:2,rejected:0}),subscribe:()=>()=>{},blocked:()=>[]}}));
import {OfflineIndicator} from './OfflineIndicator';
describe('offline header',()=>{
 it('shows icon only, explains offline capability temporarily, and hides on reconnect',async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);vi.useFakeTimers();
  const host=document.createElement('div'),root=createRoot(host);
  await act(async()=>root.render(<OfflineIndicator/>));
  const button=host.querySelector('button')!;
  expect(button.textContent).toBe('');expect(button.querySelector('svg')).not.toBeNull();
  expect(button.getAttribute('aria-label')).toContain('Offline');
  await act(async()=>button.click());
  expect(host.querySelector('[role=dialog]')?.classList.contains('is-open')).toBe(true);
  expect(host.textContent).toContain('Downloaded books');
  await act(async()=>vi.advanceTimersByTime(5500));
  expect(button.getAttribute('aria-expanded')).toBe('false');
  state.connection='online';
  await act(async()=>root.render(<OfflineIndicator/>));
  expect(host.querySelector('.offline-indicator')?.classList.contains('is-visible')).toBe(false);
  await act(async()=>root.unmount());vi.useRealTimers();vi.unstubAllGlobals();
 });
});
