import { Component, type ReactNode } from "react";
import { useStore } from "../store/designStore";
import { saveJson } from "./TopBar";

/** If the page fails to draw, offer ways back instead of a blank screen (the autosave would reload the same design). */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const retry = (before?: () => void) => {
      before?.();
      this.setState({ error: null });
    };
    const canUndo = useStore.getState().past.length > 0;
    return (
      <div className="crash">
        <h2>Something went wrong drawing this design</h2>
        <p className="muted">{error.message}</p>
        <div className="chips">
          {canUndo && (
            <button className="chip primary" onClick={() => retry(() => useStore.getState().undo())}>
              Undo the last change
            </button>
          )}
          <button className="chip" onClick={() => retry()}>
            Try again
          </button>
          <button className="chip" onClick={saveJson}>
            Save the design file
          </button>
        </div>
      </div>
    );
  }
}
