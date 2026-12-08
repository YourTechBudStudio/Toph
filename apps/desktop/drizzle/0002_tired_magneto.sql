ALTER TABLE `recording_sessions` ADD `audio_pruned_at` integer;--> statement-breakpoint
CREATE INDEX `recording_sessions_status_audio_pruned_at_idx` ON `recording_sessions` (`status`,`audio_pruned_at`);--> statement-breakpoint
CREATE INDEX `session_outputs_session_id_idx` ON `session_outputs` (`session_id`);