//! Recurring local-time/DST resolution, sleep/wake drift detection, and
//! monotonic clock-jump monitor (Phase 5G).
//!
//! Uses OS-provided local timezone rules via `chrono::Local` (no hand-coded DST tables).
//! Keeps `gitoutbox-core` completely dependency-free.

use std::time::{Instant, SystemTime, UNIX_EPOCH};

use chrono::{Local, LocalResult, NaiveDate, TimeZone};
use gitoutbox_core::recurrence::{
    generate_occurrence_dates, occurrence_key, parse_days_of_week, parse_local_time,
    RecurrenceFrequency, SimpleDate,
};
use serde::Serialize;

use crate::db::{Db, RecurringRule};

/// Clock jump threshold logged explicitly in Activity history (5 minutes).
pub const CLOCK_JUMP_WARN_SECS: i64 = 300;
/// Sleep/wake gap threshold detected via monotonic vs wall-clock drift (90 seconds).
pub const SLEEP_GAP_SECS: i64 = 90;

#[derive(Debug, Clone, Serialize)]
pub struct ResolvedOccurrence {
    pub occurrence_key: String,
    pub local_date: String,
    pub local_time: String,
    pub scheduled_time: i64,
    pub dst_note: Option<String>, // None | "gap_adjusted" | "overlap_first"
    pub dst_explanation: Option<String>,
}

/// Resolve a calendar date + wall time in an arbitrary `TimeZone`.
/// Allows deterministic DST gap/overlap testing independent of the host OS timezone.
pub fn resolve_local_datetime_in_tz<Tz: TimeZone>(
    tz: &Tz,
    date: SimpleDate,
    hour: u32,
    minute: u32,
) -> Result<(i64, Option<String>, Option<String>), String> {
    let naive_date = NaiveDate::from_ymd_opt(date.year, date.month, date.day)
        .ok_or_else(|| format!("Invalid calendar date: {}", date.format()))?;
    let naive_dt = naive_date
        .and_hms_opt(hour, minute, 0)
        .ok_or_else(|| format!("Invalid local time: {hour:02}:{minute:02}"))?;

    match tz.from_local_datetime(&naive_dt) {
        LocalResult::Single(dt) => Ok((dt.timestamp(), None, None)),
        LocalResult::Ambiguous(first, _second) => Ok((
            first.timestamp(),
            Some("overlap_first".to_string()),
            Some(
                "Local time occurs twice during DST fall-back; scheduled for the first occurrence."
                    .to_string(),
            ),
        )),
        LocalResult::None => {
            // DST spring-forward gap: advance minute-by-minute up to 3 hours to first valid local instant.
            for offset_min in 1..=180 {
                let candidate = naive_dt + chrono::Duration::minutes(offset_min);
                if let LocalResult::Single(dt) = tz.from_local_datetime(&candidate) {
                    return Ok((
                        dt.timestamp(),
                        Some("gap_adjusted".to_string()),
                        Some(format!(
                            "Local time falls inside a DST spring-forward gap; adjusted forward by {offset_min} min."
                        )),
                    ));
                }
            }
            // Fallback: UTC epoch interpretation (should never occur for standard IANA zones).
            Ok((
                naive_dt.and_utc().timestamp(),
                Some("gap_adjusted".to_string()),
                Some("Local time fell inside an unusual timezone gap.".to_string()),
            ))
        }
    }
}

/// Resolve a local calendar date + wall time to a UTC Unix timestamp using OS timezone rules.
/// Explicitly flags DST spring-forward gaps and fall-back overlaps.
pub fn resolve_local_datetime(
    date: SimpleDate,
    hour: u32,
    minute: u32,
) -> Result<(i64, Option<String>, Option<String>), String> {
    resolve_local_datetime_in_tz(&Local, date, hour, minute)
}

/// Preview upcoming occurrences for a recurring rule without mutating SQLite.
pub fn preview_rule_occurrences(
    rule: &RecurringRule,
    from_date: SimpleDate,
    count: usize,
) -> Result<Vec<ResolvedOccurrence>, String> {
    let freq = RecurrenceFrequency::parse(&rule.frequency)?;
    let start = SimpleDate::parse(&rule.start_date)?;
    let end = rule
        .end_date
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(SimpleDate::parse)
        .transpose()?;
    let days = parse_days_of_week(&rule.days_of_week)?;
    let (h, m) = parse_local_time(&rule.local_time)?;
    let max_occ = rule.max_occurrences.map(|v| v.max(0) as usize);
    let already = rule.occurrences_materialized.max(0) as usize;

    let dates =
        generate_occurrence_dates(freq, start, from_date, end, &days, max_occ, already, count);
    let mut out = Vec::with_capacity(dates.len());
    for d in dates {
        let (ts, dst_note, dst_explanation) = resolve_local_datetime(d, h, m)?;
        out.push(ResolvedOccurrence {
            occurrence_key: occurrence_key(rule.id, d, &rule.local_time),
            local_date: d.format(),
            local_time: rule.local_time.clone(),
            scheduled_time: ts,
            dst_note,
            dst_explanation,
        });
    }
    Ok(out)
}

/// Current local calendar date derived from OS timezone.
pub fn today_local_date() -> SimpleDate {
    let now = Local::now();
    SimpleDate::new(
        chrono::Datelike::year(&now),
        chrono::Datelike::month(&now),
        chrono::Datelike::day(&now),
    )
    .unwrap_or(SimpleDate {
        year: 2026,
        month: 1,
        day: 1,
    })
}

/// Tracks monotonic vs wall-clock progression to detect system sleep/wake and clock jumps.
pub struct ClockDriftMonitor {
    last_instant: Instant,
    last_wall_secs: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DriftEvent {
    None,
    SleepWakeDetected { gap_secs: i64 },
    ClockJumpForward { jump_secs: i64 },
    ClockJumpBackward { jump_secs: i64 },
}

impl Default for ClockDriftMonitor {
    fn default() -> Self {
        Self::new()
    }
}

impl ClockDriftMonitor {
    pub fn new() -> Self {
        let wall = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        Self {
            last_instant: Instant::now(),
            last_wall_secs: wall,
        }
    }

    /// Compare monotonic elapsed time against wall-clock elapsed time.
    pub fn check_and_advance(&mut self) -> DriftEvent {
        let now_inst = Instant::now();
        let now_wall = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(self.last_wall_secs);
        self.evaluate(now_inst, now_wall)
    }

    /// Deterministic testable drift check.
    pub fn evaluate_deltas(&mut self, mono_elapsed_secs: i64, wall_delta_secs: i64) -> DriftEvent {
        self.last_wall_secs = self.last_wall_secs.saturating_add(wall_delta_secs);
        let clock_diff = wall_delta_secs - mono_elapsed_secs;
        if clock_diff.abs() > CLOCK_JUMP_WARN_SECS {
            if clock_diff > 0 {
                return DriftEvent::ClockJumpForward {
                    jump_secs: clock_diff,
                };
            }
            return DriftEvent::ClockJumpBackward {
                jump_secs: clock_diff,
            };
        }
        if mono_elapsed_secs > SLEEP_GAP_SECS || wall_delta_secs > SLEEP_GAP_SECS {
            return DriftEvent::SleepWakeDetected {
                gap_secs: mono_elapsed_secs.max(wall_delta_secs),
            };
        }
        DriftEvent::None
    }

    fn evaluate(&mut self, now_inst: Instant, now_wall: i64) -> DriftEvent {
        let mono_elapsed = now_inst.duration_since(self.last_instant).as_secs() as i64;
        let wall_delta = now_wall - self.last_wall_secs;
        self.last_instant = now_inst;
        self.last_wall_secs = now_wall;

        let clock_diff = wall_delta - mono_elapsed;
        if clock_diff.abs() > CLOCK_JUMP_WARN_SECS {
            if clock_diff > 0 {
                return DriftEvent::ClockJumpForward {
                    jump_secs: clock_diff,
                };
            }
            return DriftEvent::ClockJumpBackward {
                jump_secs: clock_diff,
            };
        }
        if mono_elapsed > SLEEP_GAP_SECS {
            return DriftEvent::SleepWakeDetected {
                gap_secs: mono_elapsed,
            };
        }
        DriftEvent::None
    }
}

/// Materialize due occurrences for active recurring rules (strictly from approved drafts).
pub fn materialize_due_recurrences(db: &Db, now_secs: i64) -> usize {
    let Ok(rules) = db.list_recurring_rules(None) else {
        return 0;
    };
    let today = today_local_date();
    let mut materialized = 0usize;

    for rule in rules {
        if rule.status != "active" {
            continue;
        }
        let Ok(occurrences) = preview_rule_occurrences(&rule, today, 2) else {
            continue;
        };
        for occ in occurrences {
            if occ.scheduled_time <= now_secs + 60 {
                if let Ok(outcome) = db.materialize_recurring_occurrence(
                    rule.id,
                    &occ.occurrence_key,
                    &occ.local_date,
                    &occ.local_time,
                    occ.scheduled_time,
                    occ.dst_note.as_deref(),
                ) {
                    if outcome == "materialized" {
                        materialized += 1;
                    } else if outcome == "no_selected_drafts" {
                        let _ = db.add_activity_event(
                            "warning",
                            Some(rule.repository_id),
                            None,
                            "recurring_no_selected_drafts",
                            &format!(
                                "Recurring rule '{}' paused: no selected drafts remaining (will not fall back to FIFO).",
                                rule.name
                            ),
                            None,
                        );
                    } else if outcome == "skipped_empty" {
                        let _ = db.add_activity_event(
                            "info",
                            Some(rule.repository_id),
                            None,
                            "recurring_empty_queue",
                            &format!(
                                "Recurring rule '{}' ({}) had no eligible approved draft; skipped without creating a commit.",
                                rule.name, occ.local_date
                            ),
                            None,
                        );
                    }
                }
            }
        }
    }
    materialized
}
