-- Track scheduled and active notices separately so a watcher who was told a
-- window is upcoming still receives the requested reactivation notice (and
-- SMS) when that same window actually opens. This does not enable, alter, or
-- manufacture any SMS provider template.
ALTER TABLE timed_service_watchers ADD COLUMN last_notified_status TEXT;
