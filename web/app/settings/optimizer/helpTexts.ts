import type { InfoItem } from "@/app/portal/ui/InfoPopup";
import { MAX_LUNCH_MINUTES, MIN_LUNCH_MINUTES } from "@/lib/lunchBreak";

/** What each section's i explains: every setting in it, what it may be, and what changing it does. */
export interface HelpText { title: string; lead?: string; items: readonly InfoItem[] }

export const OFFERS_HELP: HelpText = { title: "Offers", items: [
  { name: "Offers per Search", range: "1 to 4", text: "How many appointment choices a customer gets. Each one is held while the customer decides, so more choices also hold more of the schedule." },
  { name: "Arrival Window", range: "1 to 8 hours", text: "How long each offered window is, starting on the hour. Shorter means less waiting for the customer. Longer gives the optimizer more room to fit visits together." },
  { name: "Window Threshold", range: "0 to 1000", text: "A search ends sooner once it finds more windows than this. Lower answers faster. Higher looks harder for more windows." },
] };

const HORIZON_CHOICES: readonly InfoItem[] = [
  { name: "Fixed", text: "Customers can always book the same number of weekdays, starting tomorrow." },
  { name: "Dynamic", text: "Customers can book a few weekdays past the last booked-out one, so more days open as the schedule fills." },
];
export const FIXED_HELP: HelpText = { title: "Booking Horizon", items: [...HORIZON_CHOICES,
  { name: "Horizon Length", range: "1 to 15", text: "How many weekdays are open. Higher lets customers book further ahead." },
] };
export const DYNAMIC_HELP: HelpText = { title: "Booking Horizon", items: [...HORIZON_CHOICES,
  { name: "Booked Out At", range: "50 to 100%", text: "How much of the technicians' open time must be filled for a weekday to count as booked out. Lower opens more days sooner." },
  { name: "Weekdays Added", range: "1 to 5", text: "How many weekdays open past the last booked-out one. Higher gives customers more days to choose from." },
  { name: "Longest Horizon", range: "1 to 15", text: "The furthest customers can ever book, however full the schedule is. The dashed days on the calendar are not open yet, and open as the schedule fills." },
] };

export const COSTS_HELP: HelpText = { title: "Costs", lead: "Booking and daily plans both compare choices by these costs.", items: [
  { name: "Regular Pay", range: "up to $500", text: "What a technician hour costs. Higher favors plans with less driving and waiting time." },
  { name: "Overtime Pay", range: "up to $500", text: "What an overtime hour costs. Plans avoid overtime before they look at cost, so this mostly changes the cost you see." },
  { name: "Mileage", range: "up to $25", text: "What a mile costs. Higher favors plans with fewer miles." },
  { name: "Fairness Budget", range: "0 to 100%", text: "How much more a day's plan may cost to share the work evenly. At 0%, work is shared only when it costs nothing extra." },
] };

export const BUFFERS_HELP: HelpText = { title: "Buffers", items: [
  { name: "Travel Buffer", range: "0 to 100%", text: "Extra time added to each drive, as a share of the drive. Higher protects against traffic but leaves less time for visits." },
  { name: "Plus per Drive", range: "0 to 120 min", text: "The same extra minutes added to every drive, short or long." },
  { name: "Arrival Buffer", range: "0 to 50%", text: "The end of each arrival window that plans avoid, so a long job does not make the technician late. The window is the Arrival Window set on Booking." },
  { name: "At Least", range: "0 to 240 min", text: "The smallest the arrival buffer can be. Higher protects short windows more." },
  { name: "At Most", range: "0 to 240 min", text: "The largest the arrival buffer can be. 0 turns the buffer off. It is never more than half the window." },
] };

export const SEARCH_HELP: HelpText = { title: "Search Time", lead: "Optimization and Fairness Time together can be at most 240 seconds.", items: [
  { name: "Search Method", text: "How the optimizer looks for better plans. Tabu + K Opt also moves runs of visits and untangles routes, and found cheaper plans in testing." },
  { name: "Optimization Time", range: "5 to 240 s", text: "Time spent finding the lowest-cost plan for a day. Higher can find cheaper plans, but each one takes longer." },
  { name: "Fairness Time", range: "0 to 240 s", text: "Time then spent sharing the work evenly, within the Fairness Budget. 0 skips it." },
  { name: "Early Stopping", range: "0 s or more", text: "Ends a search once its best plan has not improved for this long. 0 turns it off. It can be at most the Optimization Time." },
] };

const LUNCH_CHECKED = "Verify Changes checks a change against every booked day first. Booked appointments keep their times, so a change starts after the last day that has no room for it.";

export const LUNCH_WINDOW_HELP: HelpText = { title: "Lunch Window", lead: LUNCH_CHECKED, items: [
  { name: "Lunch", range: "On or Off", text: "On gives each technician an unpaid lunch on days their shift covers the whole window. Lunch does not count toward overtime." },
  { name: "Lunch Length", range: `${MIN_LUNCH_MINUTES} to ${MAX_LUNCH_MINUTES} min`, text: "How long each lunch is. Longer leaves less time for visits." },
  { name: "Earliest Start", text: "The earliest a lunch can start." },
  { name: "Latest End", text: "The latest a lunch can end. A wider window gives the optimizer more room to fit lunch around visits." },
] };
export const LUNCH_ROUTE_HELP: HelpText = { title: "Lunch on the Route", lead: LUNCH_CHECKED, items: [
  { name: "Lunch, Then Drive", text: "The technician eats at the customer just finished, then drives to the next one." },
  { name: "Drive, Then Lunch", text: "The technician drives to the next customer, then eats before starting the visit." },
] };

export const OVERNIGHT_HELP: HelpText = { title: "Overnight Run", items: [
  { name: "Run Every Night", range: "On or Off", text: "Looks for a better plan for each booked day, every night. When it is off, a run starts only with Run Now." },
  { name: "Run Time", range: "once a day", text: "When the run starts. It plans from the day after it starts, so a run at 2:00 AM on Tuesday begins with Wednesday." },
  { name: "Run Now", text: "Starts a run right away and shows each day as it is optimized. Nothing on the schedule changes until a dispatcher approves a plan." },
] };
