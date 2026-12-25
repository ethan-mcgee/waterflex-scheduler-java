//! Lets a cancelled search stop the integer solver, which its safe wrapper cannot do. The only unsafe code here.

#![allow(unsafe_code, reason = "the solver takes a C callback")]

use highs::Model;
use highs_sys::{
    Highs_setCallback, Highs_startCallback, HighsCallbackDataIn, HighsCallbackDataOut, kHighsCallbackMipInterrupt,
};
use std::ffi::{c_char, c_int, c_void};
use std::sync::atomic::{AtomicBool, Ordering};

/// Tells the solver to stop once the flag it was given is set.
unsafe extern "C" fn stop_when_set(
    _: c_int,
    _: *const c_char,
    _: *const HighsCallbackDataOut,
    answer: *mut HighsCallbackDataIn,
    flag: *mut c_void,
) {
    // SAFETY: `flag` is the `AtomicBool` that `solve` borrows until the solver is done, and the solver passes a valid
    // or null `answer`.
    unsafe {
        if (*flag.cast::<AtomicBool>()).load(Ordering::Relaxed)
            && let Some(answer) = answer.as_mut()
        {
            answer.user_interrupt = 1;
        }
    }
}

/// Solves the model, stopping early when `cancel` is set. The best solution so far is kept either way.
pub(crate) fn solve(mut model: Model, cancel: &AtomicBool) -> Option<highs::SolvedModel> {
    let flag = std::ptr::from_ref(cancel).cast_mut().cast::<c_void>();
    // SAFETY: the pointer is the live model's own. The solver calls back only while it solves, which ends before this
    // function returns, and the flag outlives that; it is only read.
    let set = unsafe {
        let solver = model.as_mut_ptr();
        Highs_setCallback(solver, Some(stop_when_set), flag) >= 0
            && Highs_startCallback(solver, kHighsCallbackMipInterrupt) >= 0
    };
    if !set {
        return None;
    }
    let mut solved = model.try_solve().ok()?;
    // SAFETY: as above; without a callback the solver holds no pointer to the flag any more.
    unsafe {
        Highs_setCallback(solved.as_mut_ptr(), None, std::ptr::null_mut());
    }
    Some(solved)
}
