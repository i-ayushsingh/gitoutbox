//! Recurring schedule rule & upcoming occurrence preview IPC commands (Phase 5G).

use gitoutbox_core::recurrence::{
    parse_days_of_week, parse_local_time, RecurrenceFrequency, SimpleDate,
};
use serde::Serialize;
use tauri::State;

use crate::db::{Db, RecurringRule};
use crate::error::{AppError, AppResult};
use crate::scheduler_runtime::{preview_rule_occurrences, today_local_date, ResolvedOccurrence};

#[derive(Serialize)]
pub struct RecurringRuleWithMetaDto {
    #[serde(flatten)]
    pub rule: RecurringRule,
    pub eligible_draft_count: i64,
}

#[derive(serde::Deserialize)]
pub struct RecurringRuleInput {
    pub repository_id: i64,
    pub name: String,
    pub frequency: String,
    pub days_of_week: String,
    pub local_time: String,
    pub start_date: String,
    pub end_date: Option<String>,
    pub max_occurrences: Option<i64>,
    pub target_branch: String,
    pub execution_mode: String,
    pub remote_name: Option<String>,
}

fn validate_rule_input(input: &RecurringRuleInput) -> AppResult<()> {
    let err = |msg: String| {
        AppError::validation(
            "INVALID_RECURRING_RULE",
            msg,
            "Correct the recurring rule configuration and try again.",
        )
    };
    crate::validation::validate_positive_id("repository_id", input.repository_id)?;
    if input.name.trim().is_empty() {
        return Err(err("Rule name cannot be empty.".to_string()));
    }
    crate::validation::validate_branch_name(&input.target_branch)?;
    if let Some(ref remote) = input.remote_name {
        if !remote.trim().is_empty() {
            crate::validation::validate_remote_name(remote)?;
        }
    }
    let freq = RecurrenceFrequency::parse(&input.frequency).map_err(err)?;
    let _ = parse_local_time(&input.local_time).map_err(err)?;
    let start = SimpleDate::parse(&input.start_date).map_err(err)?;
    if let Some(end_str) = input.end_date.as_deref().filter(|s| !s.trim().is_empty()) {
        let end = SimpleDate::parse(end_str).map_err(err)?;
        if end < start {
            return Err(err(
                "End date cannot be earlier than start date.".to_string()
            ));
        }
    }
    if freq == RecurrenceFrequency::CustomDays {
        let days = parse_days_of_week(&input.days_of_week).map_err(err)?;
        if days.is_empty() {
            return Err(err(
                "Select at least one weekday for custom recurrence.".to_string()
            ));
        }
    }
    if !matches!(
        input.execution_mode.as_str(),
        "commit_only" | "commit_and_push"
    ) {
        return Err(err(format!(
            "Unsupported execution mode: '{}'",
            input.execution_mode
        )));
    }
    if let Some(m) = input.max_occurrences {
        if m < 1 {
            return Err(err("Occurrence limit must be at least 1.".to_string()));
        }
    }
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_recurring_rule(
    db: State<'_, Db>,
    input: RecurringRuleInput,
) -> AppResult<RecurringRuleWithMetaDto> {
    validate_rule_input(&input)?;
    let rule = db
        .create_recurring_rule(
            input.repository_id,
            &input.name,
            &input.frequency,
            &input.days_of_week,
            &input.local_time,
            "local",
            &input.start_date,
            input.end_date.as_deref().filter(|s| !s.trim().is_empty()),
            input.max_occurrences,
            &input.target_branch,
            &input.execution_mode,
            input
                .remote_name
                .as_deref()
                .filter(|s| !s.trim().is_empty()),
        )
        .map_err(AppError::from_db_err)?;
    let eligible_draft_count = db.count_eligible_drafts_for_rule(rule.id).unwrap_or(0);
    Ok(RecurringRuleWithMetaDto {
        rule,
        eligible_draft_count,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_recurring_rule(
    db: State<'_, Db>,
    rule_id: i64,
    input: RecurringRuleInput,
) -> AppResult<RecurringRuleWithMetaDto> {
    validate_rule_input(&input)?;
    let rule = db
        .update_recurring_rule(
            rule_id,
            &input.name,
            &input.frequency,
            &input.days_of_week,
            &input.local_time,
            input.end_date.as_deref().filter(|s| !s.trim().is_empty()),
            input.max_occurrences,
            &input.execution_mode,
            input
                .remote_name
                .as_deref()
                .filter(|s| !s.trim().is_empty()),
        )
        .map_err(AppError::from_db_err)?;
    let eligible_draft_count = db.count_eligible_drafts_for_rule(rule.id).unwrap_or(0);
    Ok(RecurringRuleWithMetaDto {
        rule,
        eligible_draft_count,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_recurring_rules(
    db: State<'_, Db>,
    repository_id: Option<i64>,
) -> AppResult<Vec<RecurringRuleWithMetaDto>> {
    let rules = db
        .list_recurring_rules(repository_id)
        .map_err(AppError::from_db_err)?;
    let mut out = Vec::with_capacity(rules.len());
    for rule in rules {
        let eligible_draft_count = db.count_eligible_drafts_for_rule(rule.id).unwrap_or(0);
        out.push(RecurringRuleWithMetaDto {
            rule,
            eligible_draft_count,
        });
    }
    Ok(out)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn toggle_recurring_rule(db: State<'_, Db>, rule_id: i64, paused: bool) -> AppResult<()> {
    let next = if paused { "paused" } else { "active" };
    db.set_recurring_rule_status(rule_id, next).map_err(|e| {
        let text = e.to_string();
        if text.contains("NO_SELECTED_DRAFTS") {
            AppError::validation(
                "NO_SELECTED_DRAFTS",
                "Cannot resume a selected-draft recurring rule while no eligible drafts are assigned.",
                "Assign one or more eligible drafts before resuming.",
            )
        } else {
            AppError::from_db_err(e)
        }
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_recurring_rule(db: State<'_, Db>, rule_id: i64) -> AppResult<()> {
    db.delete_recurring_rule(rule_id)
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn preview_recurring_occurrences(
    db: State<'_, Db>,
    rule_id: i64,
    count: Option<usize>,
) -> AppResult<Vec<ResolvedOccurrence>> {
    let rule = db
        .get_recurring_rule(rule_id)
        .map_err(AppError::from_db_err)?;
    preview_rule_occurrences(&rule, today_local_date(), count.unwrap_or(10).clamp(1, 30)).map_err(
        |e| {
            AppError::validation(
                "RECURRENCE_PREVIEW_FAILED",
                e,
                "Review recurring rule dates and local time.",
            )
        },
    )
}

#[tauri::command(rename_all = "snake_case")]
pub async fn preview_recurring_draft(
    input: RecurringRuleInput,
    count: Option<usize>,
) -> AppResult<Vec<ResolvedOccurrence>> {
    validate_rule_input(&input)?;
    let synthetic = RecurringRule {
        id: 0,
        repository_id: input.repository_id,
        name: input.name,
        frequency: input.frequency,
        days_of_week: input.days_of_week,
        local_time: input.local_time,
        timezone: "local".to_string(),
        start_date: input.start_date,
        end_date: input.end_date,
        max_occurrences: input.max_occurrences,
        occurrences_materialized: 0,
        target_branch: input.target_branch,
        execution_mode: input.execution_mode,
        remote_name: input.remote_name,
        consumption_mode: "fifo".to_string(),
        status: "active".to_string(),
        created_at: 0,
        updated_at: 0,
    };
    preview_rule_occurrences(
        &synthetic,
        today_local_date(),
        count.unwrap_or(8).clamp(1, 30),
    )
    .map_err(|e| {
        AppError::validation(
            "RECURRENCE_PREVIEW_FAILED",
            e,
            "Review recurring rule dates and local time.",
        )
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn set_recurring_rule_drafts(
    db: State<'_, Db>,
    rule_id: i64,
    consumption_mode: String,
    draft_ids: Vec<i64>,
) -> AppResult<()> {
    db.set_recurring_rule_drafts(rule_id, &consumption_mode, &draft_ids)
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_recurring_rule_drafts(db: State<'_, Db>, rule_id: i64) -> AppResult<Vec<i64>> {
    db.list_recurring_rule_drafts(rule_id)
        .map_err(AppError::from_db_err)
}
