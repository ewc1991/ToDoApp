import React from 'react'
import { hardRefresh, REFRESH_OFFLINE } from '../utils/hardRefresh.js'

// Without this, a single bad record (or any render throw) blanks the whole PWA
// with no way back other than clearing site data by hand.
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null, refreshFailed: false }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('Unhandled render error:', error, info)
  }

  refresh = async () => {
    if (!(await hardRefresh())) this.setState({ refreshFailed: true })
  }

  render() {
    if (!this.state.error) return this.props.children

    return (
      <div className="error-boundary">
        <div className="error-boundary-card">
          <div className="error-boundary-icon">⚠</div>
          <h1 className="error-boundary-title">Something went wrong</h1>
          <p className="error-boundary-text">
            The app hit an unexpected error. Your data is saved — reloading usually fixes it.
          </p>
          <div className="error-boundary-actions">
            <button className="btn btn-primary" onClick={() => window.location.reload()}>
              Reload
            </button>
            <button className="btn btn-secondary" onClick={this.refresh}>
              Clear Cache &amp; Reload
            </button>
          </div>
          {this.state.refreshFailed && <p className="error-boundary-text">{REFRESH_OFFLINE}</p>}
          <details className="error-boundary-details">
            <summary>Technical details</summary>
            <pre>{String(this.state.error?.stack || this.state.error)}</pre>
          </details>
        </div>
      </div>
    )
  }
}
