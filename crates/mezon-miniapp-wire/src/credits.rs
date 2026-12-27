#[derive(Debug, Clone)]
pub struct CreditTracker {
    pub max_credits: u8,
    credits: u8,
}

impl CreditTracker {
    pub fn new(max_credits: u8) -> Self {
        Self {
            max_credits,
            credits: max_credits,
        }
    }

    pub fn available(&self) -> u8 {
        self.credits
    }

    pub fn can_send(&self) -> bool {
        self.credits > 0
    }

    pub fn consume(&mut self) -> bool {
        if self.credits == 0 {
            return false;
        }
        self.credits -= 1;
        true
    }

    pub fn ack(&mut self, granted: u8) {
        self.credits = self.credits.saturating_add(granted).min(self.max_credits);
    }
}
