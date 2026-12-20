// ensureTargets materializes project defaults before explicit selection.
// Only a pristine, unselected default is structural. Keep checking its ACL
// and account activity even though it is not returned as a destination.
// Aliases: p = posts, t = post_targets.
export const unusedProjectDefaultSql = `(
  t.enabled=0 AND t.state='PENDING' AND t.attempts=0
  AND t.next_attempt_at IS NULL AND t.external_id IS NULL
  AND t.external_url IS NULL AND t.published_at IS NULL
  AND t.last_error IS NULL AND t.override_text IS NULL
  AND EXISTS (SELECT 1 FROM project_default_targets d
    WHERE d.project_id=p.project_id AND d.account_id=t.account_id
    AND d.created_at<=p.created_at)
  AND NOT EXISTS (SELECT 1 FROM target_renditions r WHERE r.target_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM publication_units u WHERE u.target_id=t.id)
)`;
