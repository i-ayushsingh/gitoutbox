//! Pure-std recurring calendar date math (Phase 5G).
//!
//! Computes deterministic local calendar dates (`YYYY-MM-DD`) and occurrence keys
//! for `daily`, `weekdays`, `weekly`, and `custom_days` rules. Handles leap years,
//! Feb 29, month-end, and year rollovers. Timezone/DST wall-clock resolution is
//! intentionally delegated to OS-provided TZ rules in `src-tauri`.

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct SimpleDate {
    pub year: i32,
    pub month: u32, // 1..=12
    pub day: u32,   // 1..=31
}

impl SimpleDate {
    pub fn is_leap_year(year: i32) -> bool {
        (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
    }

    pub fn days_in_month(year: i32, month: u32) -> u32 {
        match month {
            1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
            4 | 6 | 9 | 11 => 30,
            2 => {
                if Self::is_leap_year(year) {
                    29
                } else {
                    28
                }
            }
            _ => 30,
        }
    }

    pub fn new(year: i32, month: u32, day: u32) -> Result<Self, String> {
        if !(1..=12).contains(&month) {
            return Err(format!("Invalid month: {month}"));
        }
        let max_d = Self::days_in_month(year, month);
        if day < 1 || day > max_d {
            return Err(format!("Invalid day {day} for {year:04}-{month:02}"));
        }
        Ok(Self { year, month, day })
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        let mut parts = raw.trim().split('-');
        let y = parts
            .next()
            .ok_or_else(|| format!("Invalid date '{raw}'"))?
            .parse::<i32>()
            .map_err(|_| format!("Invalid year in '{raw}'"))?;
        let m = parts
            .next()
            .ok_or_else(|| format!("Invalid date '{raw}'"))?
            .parse::<u32>()
            .map_err(|_| format!("Invalid month in '{raw}'"))?;
        let d = parts
            .next()
            .ok_or_else(|| format!("Invalid date '{raw}'"))?
            .parse::<u32>()
            .map_err(|_| format!("Invalid day in '{raw}'"))?;
        if parts.next().is_some() {
            return Err(format!("Invalid date '{raw}'"));
        }
        Self::new(y, m, d)
    }

    pub fn format(self) -> String {
        format!("{:04}-{:02}-{:02}", self.year, self.month, self.day)
    }

    pub fn next_day(self) -> Self {
        let max_d = Self::days_in_month(self.year, self.month);
        if self.day < max_d {
            Self {
                year: self.year,
                month: self.month,
                day: self.day + 1,
            }
        } else if self.month < 12 {
            Self {
                year: self.year,
                month: self.month + 1,
                day: 1,
            }
        } else {
            Self {
                year: self.year + 1,
                month: 1,
                day: 1,
            }
        }
    }

    /// ISO weekday: 1 = Monday .. 7 = Sunday (Tomohiko Sakamoto's algorithm).
    pub fn iso_weekday(self) -> u8 {
        const T: [i32; 12] = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
        let y = if self.month < 3 {
            self.year - 1
        } else {
            self.year
        };
        let dow = (y + y / 4 - y / 100 + y / 400 + T[(self.month - 1) as usize] + self.day as i32)
            .rem_euclid(7);
        if dow == 0 {
            7
        } else {
            dow as u8
        }
    }
}

/// Parse `HH:MM` (24-hour local wall time).
pub fn parse_local_time(raw: &str) -> Result<(u32, u32), String> {
    let (h_str, m_str) = raw
        .trim()
        .split_once(':')
        .ok_or_else(|| format!("Invalid time '{raw}', expected HH:MM"))?;
    let h = h_str
        .parse::<u32>()
        .map_err(|_| format!("Invalid hour in '{raw}'"))?;
    let m = m_str
        .parse::<u32>()
        .map_err(|_| format!("Invalid minute in '{raw}'"))?;
    if h > 23 || m > 59 {
        return Err(format!("Time out of range: '{raw}'"));
    }
    Ok((h, m))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecurrenceFrequency {
    Daily,
    Weekdays,
    Weekly,
    CustomDays,
}

impl RecurrenceFrequency {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "daily" => Ok(Self::Daily),
            "weekdays" => Ok(Self::Weekdays),
            "weekly" => Ok(Self::Weekly),
            "custom_days" => Ok(Self::CustomDays),
            other => Err(format!("Unsupported recurrence frequency: '{other}'")),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Daily => "daily",
            Self::Weekdays => "weekdays",
            Self::Weekly => "weekly",
            Self::CustomDays => "custom_days",
        }
    }
}

pub fn parse_days_of_week(raw: &str) -> Result<Vec<u8>, String> {
    let mut days = Vec::new();
    for part in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        let d = part
            .parse::<u8>()
            .map_err(|_| format!("Invalid weekday '{part}'"))?;
        if !(1..=7).contains(&d) {
            return Err(format!("Weekday out of range (1=Mon..7=Sun): {d}"));
        }
        if !days.contains(&d) {
            days.push(d);
        }
    }
    days.sort();
    Ok(days)
}

pub fn date_matches_rule(
    date: SimpleDate,
    frequency: RecurrenceFrequency,
    start_date: SimpleDate,
    days_of_week: &[u8],
) -> bool {
    if date < start_date {
        return false;
    }
    match frequency {
        RecurrenceFrequency::Daily => true,
        RecurrenceFrequency::Weekdays => (1..=5).contains(&date.iso_weekday()),
        RecurrenceFrequency::Weekly => date.iso_weekday() == start_date.iso_weekday(),
        RecurrenceFrequency::CustomDays => days_of_week.contains(&date.iso_weekday()),
    }
}

/// Generate up to `count` matching dates starting at or after `from_date`.
#[allow(clippy::too_many_arguments)]
pub fn generate_occurrence_dates(
    frequency: RecurrenceFrequency,
    start_date: SimpleDate,
    from_date: SimpleDate,
    end_date: Option<SimpleDate>,
    days_of_week: &[u8],
    max_occurrences: Option<usize>,
    already_materialized: usize,
    count: usize,
) -> Vec<SimpleDate> {
    if count == 0 {
        return Vec::new();
    }
    if frequency == RecurrenceFrequency::CustomDays && days_of_week.is_empty() {
        return Vec::new();
    }
    let remaining_cap = max_occurrences.map(|m| m.saturating_sub(already_materialized));
    if remaining_cap == Some(0) {
        return Vec::new();
    }
    let limit = match remaining_cap {
        Some(rem) => count.min(rem),
        None => count,
    };

    let mut cur = if from_date < start_date {
        start_date
    } else {
        from_date
    };
    let mut out = Vec::with_capacity(limit);
    // Bound loop to 8 years so malformed configs can never spin forever.
    for _ in 0..(366 * 8) {
        if let Some(end) = end_date {
            if cur > end {
                break;
            }
        }
        if date_matches_rule(cur, frequency, start_date, days_of_week) {
            out.push(cur);
            if out.len() >= limit {
                break;
            }
        }
        cur = cur.next_day();
    }
    out
}

/// Deterministic occurrence identity preventing duplicate materialization after restart/sleep/DST.
pub fn occurrence_key(rule_id: i64, date: SimpleDate, local_time: &str) -> String {
    format!("rule-{rule_id}-{}T{}", date.format(), local_time.trim())
}
