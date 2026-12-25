//! The constant-time bound on 100,000 moved routes: it never rejects a route that has a timing, never claims a cost above
//! the real one, and says the same whether a route is bounded whole or from two pieces.

mod common;

use common::{Random, town_day};
use engine::problem::Problem;
use engine::segment::{Bound, Stretch, bound, bound_route};
use engine::timing::solve;

fn stretch(problem: &Problem, route: &[usize]) -> Stretch {
    let mut whole = Stretch::visit(problem, route[0]);
    for pair in route.windows(2) {
        let road = problem.onward(problem.place(pair[0]), pair[1]).expect("a road");
        whole = whole.join(road, &Stretch::visit(problem, pair[1]));
    }
    whole
}

/// Puts every visit where it first fits, so that the moves start from routes a technician could work.
fn plan(problem: &Problem, random: &mut Random) -> Vec<Vec<usize>> {
    let mut routes = vec![Vec::new(); problem.technicians.len()];
    for visit in 0..problem.visits.len() {
        let from = random.index(routes.len());
        'placed: for turn in 0..routes.len() {
            let technician = (from + turn) % routes.len();
            for position in 0..=routes[technician].len() {
                let mut tried = routes[technician].clone();
                tried.insert(position, visit);
                if solve(problem, technician, &tried).is_some() {
                    routes[technician] = tried;
                    break 'placed;
                }
            }
        }
    }
    routes
}

#[test]
fn never_rejects_a_route_with_a_timing() {
    let (mut moved, mut rejected, mut holds, mut impossible, mut unknown) = (0, 0, 0, 0, 0);
    for seed in 0..100 {
        let problem = Problem::new(&town_day(seed)).expect("a valid day");
        let random = &mut Random::new(seed);
        let routes = plan(&problem, random);
        for _ in 0..1000 {
            // The tails of two routes change places: moving one visit, several or a whole route are cases of it.
            let (one, two) = (random.index(routes.len()), random.index(routes.len()));
            let (cut, from) = (random.index(routes[one].len() + 1), random.index(routes[two].len() + 1));
            let to = from + random.index(routes[two].len() - from + 1);
            let mut route = routes[one][..cut].to_vec();
            route.extend(routes[two][from..to].iter().filter(|visit| !routes[one].contains(visit)));
            if random.one_in(2) {
                route.extend(&routes[one][cut..]);
            }
            moved += 1;
            let claimed = bound_route(&problem, one, &route);
            let timing = solve(&problem, one, &route);
            impossible += i32::from(timing.is_none());
            match (claimed, &timing) {
                (Bound::Hopeless, Some(_)) => panic!("day {seed}: the bound rejects {route:?} of technician {one}"),
                (Bound::Hopeless, None) => rejected += 1,
                (Bound::Unknown, _) => unknown += 1,
                (Bound::Cost(least), Some(timing)) => {
                    assert!(
                        least <= timing.cost,
                        "day {seed}: {route:?} of technician {one} costs less than its bound"
                    );
                    holds += 1;
                }
                (Bound::Cost(_), None) => {}
            }
            if route.len() > 1 && claimed != Bound::Unknown {
                let (head, tail) = route.split_at(1 + random.index(route.len() - 1));
                let road = problem.onward(problem.place(head[head.len() - 1]), tail[0]).expect("a road");
                let joined = stretch(&problem, head).join(road, &stretch(&problem, tail));
                let out = problem.onward(one, head[0]).expect("a road");
                let back = problem.homeward(tail[tail.len() - 1], one).expect("a road");
                assert_eq!(claimed, bound(&problem, one, out, &joined, back), "day {seed}: joining {route:?}");
            }
        }
    }
    println!(
        "{moved} moves: {impossible} have no timing, {rejected} of them rejected by the bound; {holds} hold; {unknown} not bounded"
    );
    assert_eq!(moved, 100_000);
    assert!(holds > 10_000 && rejected > 10_000, "the moves should be of both kinds");
}
