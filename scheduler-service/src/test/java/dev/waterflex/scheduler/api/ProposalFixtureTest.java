package dev.waterflex.scheduler.api;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.waterflex.scheduler.CalculationTransport;
import dev.waterflex.scheduler.MetroRouting;
import dev.waterflex.scheduler.Required;
import dev.waterflex.scheduler.RoadClient;
import dev.waterflex.scheduler.SearchAdmission;
import dev.waterflex.scheduler.optimizer.*;
import java.io.IOException;
import java.util.*;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import static dev.waterflex.scheduler.api.MadeUpRequests.*;
import static org.mockito.Mockito.*;

/**
 * Keeps {@code scheduler-rs/fixtures/proposals.jsonl} equal to what this scheduler answers to the same made-up requests,
 * sound ones and spoiled ones, when its search only finds the current routes again. The Rust service's
 * {@code java_proposals} test must answer every one of them the same way, so a change to how either side reads, checks or
 * writes them fails one of the two tests. After an intended change, write the file again with
 * {@code ./mvnw -pl scheduler-service -am test -Dtest=ProposalFixtureTest -Dsurefire.failIfNoSpecifiedTests=false -Dengine.fixtures=write}.
 * {@code -Dengine.fixtures.count} and {@code -Dengine.fixtures.file} write a larger set somewhere else.
 */
class ProposalFixtureTest {
    private static final int COMMITTED = 150;
    private static final ObjectMapper JSON = new ObjectMapper();
    /** What a search can say of a plan that is taken, and of one that is not. */
    private static final String[] TAKEN = {"COST_REDUCTION", "FAIRNESS_IMPROVEMENT", "OVERTIME_REDUCTION", "BUFFER_IMPROVEMENT"},
            REFUSED = {"NO_POLICY_IMPROVEMENT", "FAIRNESS_REGRESSION_WITHIN_ALLOWANCE", "OVERTIME_PROHIBITED"};

    private @Nullable String digest;
    private final DailyProposals scheduler = scheduler();

    @Test void theCommittedAnswersAreJavas() throws IOException { check("proposals.jsonl", COMMITTED, this::lines); }

    private String lines(int count) throws IOException {
        StringBuilder lines = new StringBuilder();
        for (int example = 0; example < count; example++) {
            // Seeds next to each other would all begin with the same number.
            Random random = new Random(example * 0x9E3779B97F4A7C15L);
            boolean repair = random.nextInt(4) == 0, spoiled = random.nextInt(3) == 0;
            String body = body(request(random, repair), spoiled, random);
            digest = null;
            DailyProposals.Reply reply = repair ? scheduler.repair("tenant", body) : scheduler.create("tenant", body);
            // This scheduler fails when nobody works, and when a technician and an appointment share an ID.
            if (reply.status() == 500) continue;
            ObjectNode line = Required.value(JSON.createObjectNode());
            line.put("name", "request-" + example).put("repair", repair).put("body", body).put("digest", digest).put("status", reply.status())
                    .put("answer", reply.json().replaceAll("prop-[0-9a-f-]{36}", "prop-00000000-0000-4000-8000-000000000000"));
            lines.append(JSON.writeValueAsString(line)).append('\n');
        }
        return Required.value(lines.toString());
    }

    /** The scheduler on made-up roads, with a store that only notes the request's digest and a search that returns the plan it was given. */
    private DailyProposals scheduler() {
        PublicApiStore store = mock(PublicApiStore.class, call -> {
            if (!call.getMethod().getName().equals("claim")) return RETURNS_DEFAULTS.answer(call);
            digest = call.getArgument(3);
            return new PublicApiStore.Started("owner");
        });
        RoadClient roads = mock(RoadClient.class, call -> switch (call.getMethod().getName()) {
            case "activeIdentity" -> "made-up";
            case "matrix" -> matrix(Required.value(call.getArgument(0)));
            default -> throw new AssertionError("Unexpected routing call " + call.getMethod().getName());
        });
        CalculationTransport search = new CalculationTransport() {
            @Override public DailyCalculation.Result daily(DayPlan plan, SchedulingPolicy.Rules policy, DailySolver solver, DailyCalculation.Allocation allocation) {
                boolean repair = plan.getMode() == DayPlan.Mode.REPAIR;
                int pick = number(Required.value(plan.getVisits().getFirst().getWindowStart().toString()), 24);
                boolean taken = repair ? DailyCalculation.valid(plan) : pick % 2 == 0;
                String reason = repair ? taken ? "Repair feasible" : "Repair infeasible" : Required.value(taken ? TAKEN[pick / 2 % 4] : REFUSED[pick / 2 % 3]);
                return new DailyCalculation.Result(plan, plan, taken, reason, 0, new DailySolver.Diagnostics("none", "", Required.value(List.of()), null));
            }
        };
        return new DailyProposals(store, mock(MetroRouting.class, _ -> roads), MadeUpRequests::locate, search, mock(DailySolvers.class),
                new SearchAdmission(1, 8), new RunningRequests(), mock(DailyJobs.class), mock(DailyQueue.class), CLOCK);
    }
}
