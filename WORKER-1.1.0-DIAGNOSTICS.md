# DEVZIKKY Website 1.0.2 — Worker diagnostics compatibility

This dashboard-only patch displays the worker's `outcome`, `classification`, HTTP status, execution duration, browser engine attempts, and allowlisted response diagnostic headers in the job detail view.

The Vercel SFTP bridge remains short-lived and continues to enqueue/read worker files. The 15-minute execution budget belongs to the panel worker, not the Vercel API request. Keep the bridge's existing short `maxDuration` settings; do not set a 900-second duration for the SFTP bridge.
