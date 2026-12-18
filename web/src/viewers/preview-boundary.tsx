import { Component, type ReactNode } from 'react';

export class PreviewBoundary extends Component<{children: ReactNode}, {failed: boolean}> {
 state = {failed: false};
 static getDerivedStateFromError() {return {failed: true};}
 render() {
  return this.state.failed ? <p role="alert">Preview unavailable. Return to the source or download the file.</p> : this.props.children;
 }
}
