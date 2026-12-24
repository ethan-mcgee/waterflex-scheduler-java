# Dealerships and depots

A dealership owns any number of depots across metros. Each depot has one owner, one metro, a verified map pin, and a dated departure and return policy. A technician's dealership and metro come from the depot assignment effective on the service date. Assignments and policies begin at midnight UTC date keys, interpreted as America/Chicago service calendar dates.

## Deployment owner audit

Before applying `20260923120000_multi_depot_dealerships`, run this query on the target database:

```sql
SELECT p.id AS depot_id, p.name, count(d.id) AS owner_count,
       array_agg(d.id) FILTER (WHERE d.id IS NOT NULL) AS dealership_ids
FROM depot p LEFT JOIN dealership d ON d."depotId" = p.id
GROUP BY p.id, p.name
HAVING count(d.id) <> 1;
```

Every result needs an explicit owner decision. For a depot with no owner, create a dealership with that depot's ID and the approved organization name in the old schema before deploying. For a depot with several dealerships, resolve the organization owner and technician relationships explicitly. The migration refuses either state. It does not create an LLC or guess an owner. Run the audit again and require zero rows before deployment. Existing technician assignments and every dated dealership endpoint policy are copied to the corresponding depot. The migration preserves optimization endpoint snapshots.

## Setup and moves

Create the dealership on `/branches` (formerly `/dealerships`, which redirects), then add each depot with a metro, full street address, confirmed pin, and departure and return policy. The address lookup is canceled when the address changes. The pin may be adjusted within 250 meters of a fresh geocoder candidate. The server checks that distance again before saving the address, geocoder coordinates and precision, final pin coordinates, and confirmation time. Older depot rows keep nullable address and provenance fields. When the tile archive does not cover the candidate, the page shows the candidate coordinates and allows creation without a map. A geocoder candidate is still required. Failed creation keeps all entered values and displays the error in the form.

The list counts active technicians whose latest assignment effective today points to each depot. It shows the policy effective today separately from the next scheduled policy. Saving a policy replaces that next scheduled date when present. Otherwise it takes effect today before the 6:00 a.m. America/Chicago cutoff or tomorrow after it. The API returns the saved effective date. Booked routes and active holds remain protected by the scheduling service.

Use Edit dealership to rename an organization. Use Edit details on a depot to change its name or address. The saved address appears in the editor; older depots with no saved address show an unavailable message and can be given a complete address. A name-only edit retains the existing pin. After changing any address field, wait for geocoding, adjust the map pin if needed, and explicitly confirm it before saving. The server checks the fresh geocode and 250 meter pin distance again. Address and pin changes take effect immediately. The scheduler rejects active holds, today's booked routes after the 6:00 a.m. cutoff, and booked routes that cannot be replanned within their customer windows. A failed save leaves the editor and entered values open. Ownership, metro, and dated route policy retain their separate controls. Existing optimization endpoint snapshots remain historical; a new calculation of an older date uses the current depot location.

Add a technician on `/technicians` with a depot; their first assignment starts at `1900-01-01`. The dated move control is inside Edit profile and has its own save action. It calls `POST /api/technicians/{id}/depot-assignments` with `{ "depotId": "...", "effectiveDate": "YYYY-MM-DD" }`. Its destination choices use the assignment effective on the proposed move date. The main profile still shows the current assignment and scheduled moves. A depot policy edit calls `PUT /api/depots/{id}/policy`.

Moves stay within one dealership. A same-metro move checks active holds and replans booked routes without changing customer windows. A cross-metro move starts after the last date in the client's booking horizon (`bookingHorizonWeekdays` weekdays from tomorrow) and rejects any booked appointment or active hold on or after the move date. A prior service date keeps its original depot, route policy, and metro. A new optimization preview uses the effective assignment and policy; applying an older preview fails when its configuration fingerprint has changed. Saved before and after geometry keeps its endpoint snapshots.

## Route endpoints

Each depot policy selects `HOME` or `DEPOT` for departure and for return independently, so all four combinations are available, and every technician assigned to the depot uses it. The departure and return legs are separate directed road trips. Every working segment divided by approved time off uses the selected endpoints, and the route's paid time, travel, mileage, daily and overtime limits, booking feasibility, optimization score and dispatch road geometry include those legs. Travel from home to a depot before a depot departure is outside the modeled route. A depot endpoint needs the depot's confirmed pin.

## Technician profiles and weekly availability

`Technician` stores nullable email, phone and bio, legacy home address components, and a required hex color used by the Dispatch Board, Dispatch Map, roster avatars and the schedule's day calendar.

Weekly hours are versioned. `technician_availability_version` stores the date a seven-day template takes effect, with seven `technician_availability_day` rows (Sunday through Saturday). Available days need a valid start and end minute; off days store null hours. Missing versions, missing days and invalid available hours are errors, never treated as off days. A date-specific `technician_shift_override` takes precedence over the weekly day.

- `POST /api/technicians` validates profile fields, metro, qualifications, a complete seven-day template and a confirmed geocoder pin, and creates the technician, qualifications and first template in one write.
- `PATCH /api/technicians/[id]` saves name, nullable contacts, bio and color.
- `PUT /api/technicians/[id]/standard-availability` validates all seven days, replaces any future version, and schedules the new one for the day after the client's booking horizon (`bookingHorizonWeekdays` weekdays, see `nextTemplateEffectiveDate` in `web/lib/technicianAvailability.ts`), calculated in America/Chicago. It rejects an edit that would put a booked appointment from today on outside its day's new hours. Holds are not checked: a hold is confirmed against a fresh snapshot, so a changed day makes it stale.

The portal resolves the effective version and any override for each service date (`resolveWeeklyDay`, called from `web/lib/clientSnapshot.ts`) and sends the resolved hours to the scheduler in the client snapshot. The roster's weekly grid is read only; Edit profile shows the current and pending versions and saves a new one.

## Lunch rule versions

The client's unpaid lunch break rule (on or off, length, window and order) is dated like weekly hours. `client_lunch_rule` stores each version with the date it takes effect, midnight UTC as `technician_availability_version` stores it. Every client has a `1900-01-01` version, so every date has exactly one rule, and a missing or broken version stops the snapshot rather than being read as lunch off. Each date takes the version in effect on it (`lunchRuleOn` in `web/lib/lunchBreak.ts`), in the snapshot, in recurring demand and in the day view's drive shading. Adding, changing or removing a version moves every client technician's `lastModified`.

The Lunch Break tab of `/settings/optimizer` shows the latest rule, the last change still to come or else the one in effect, and starts a change in two steps:

1. **Verify Changes** (`POST /api/clients/lunch-rule/check`) evaluates every booked technician-day whose rule the change moves at its planned starts (`keepPlannedStarts`), once under the rule in effect and once under the change. A day that holds now and would not under the change is in the way; a day that already does not hold never blocks a change, which may be the one that repairs it. The check only reads.
2. **Start** (`PUT /api/clients/lunch-rule`) starts the change on the immediate date, today before the 6:00 a.m. America/Chicago cutoff and otherwise tomorrow, when no booked day is in the way (`when: "NOW"`). When some are, it starts on the soonest safe date (`when: "SOONEST"`), the day after the last of them (`soonestSafeDate` in `web/lib/lunchRuleChangeCore.ts`). Each technician-day is evaluated on its own and a change from any date puts its rule on every date from it on, so a change from a later date breaks exactly the days in the way from that date on, and the check needs no further evaluation to find it. The immediate save is refused with the technician-days listed when any booked day would break. The soonest save sends the date the page showed and is refused as stale when the soonest date has moved since the check.

The check answers as newline-delimited JSON (`web/lib/lunchCheck.ts`), one line as soon as each booked day is known, so the page can show the days as they pass:

- **`start`:** today, the immediate date, the booked days that will be checked and the part of the day to draw.
- **`day`:** one booked day and its technicians without room, each with the reason. For `NO_ROOM_FOR_LUNCH` it adds the technician's visits and drives around lunch and the longest free time between them (`web/lib/lunchRoomCore.ts`), from the same drawn route the Schedule shows. When that route cannot be drawn, only the reason is given.
- **`done`:** the date the change can start on.
- **`refused`:** why the check stopped, such as a busy scheduler.

A check whose last line is neither `done` nor `refused` did not finish, and the page says so. Closing the window stops the check between two days. The check and the save share one evaluation (`evaluateDays` in `web/lib/lunchRuleChange.ts`), so they cannot disagree.

A change replaces every version from its own date on and keeps the ones before it, so a change that starts later never undoes one applied sooner. **Cancel Change** (`DELETE /api/clients/lunch-rule`) removes the last change still to come; the same check runs first, with `{"change": "CANCEL"}`, and a cancel that a booked day has no room for is refused. The save finds the booked days, the versions and every checked technician-day's `lastModified` again inside a serializable transaction that locks the client's settings row, and refuses as stale when any of them moved. Holds are not checked; a hold is confirmed against a fresh snapshot.
