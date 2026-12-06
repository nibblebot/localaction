package cli

import (
	"regexp"
	"strconv"
	"time"
)

var (
	dayPattern    = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	offsetPattern = regexp.MustCompile(`^\+(\d{1,5})$`)
)

// parseDate reads a date argument D (contract §12): YYYY-MM-DD, today, tomorrow, or +N days from
// today, in local time. relative reports whether the day depends on today. A YYYY-MM-DD that is
// not a real day passes through for the server to reject.
func parseDate(flag, s string) (day string, relative bool, err error) {
	today := time.Now()
	switch {
	case dayPattern.MatchString(s):
		return s, false, nil
	case s == "today":
		return today.Format(time.DateOnly), true, nil
	case s == "tomorrow":
		return today.AddDate(0, 0, 1).Format(time.DateOnly), true, nil
	}
	if m := offsetPattern.FindStringSubmatch(s); m != nil {
		n, _ := strconv.Atoi(m[1])
		return today.AddDate(0, 0, n).Format(time.DateOnly), true, nil
	}
	return "", false, usageErr("--%s %q: want YYYY-MM-DD, today, tomorrow, or +N", flag, s)
}

// parseDay is parseDate for filters, which also require a real day.
func parseDay(flag, s string) (string, error) {
	day, _, err := parseDate(flag, s)
	if err != nil {
		return "", err
	}
	if _, err := time.Parse(time.DateOnly, day); err != nil {
		return "", usageErr("--%s %q is not a real day", flag, s)
	}
	return day, nil
}
