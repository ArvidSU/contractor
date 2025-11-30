/**
 * @jest-environment jsdom
 */

import * as fs from 'fs';
import * as path from 'path';

describe('State Filter Feature', () => {
  let htmlContent: string;

  beforeAll(() => {
    const indexPath = path.join(__dirname, '..', 'index.html');
    htmlContent = fs.readFileSync(indexPath, 'utf-8');
  });

  describe('stateFilters object', () => {
    it('should have stateFilters defined in the Alpine.js component', () => {
      expect(htmlContent).toContain('stateFilters');
    });

    it('should have stateFilters with all five task states', () => {
      expect(htmlContent).toContain('stateFilters.draft');
      expect(htmlContent).toContain('stateFilters.approved');
      expect(htmlContent).toContain('stateFilters.in_progress');
      expect(htmlContent).toContain('stateFilters.passed');
      expect(htmlContent).toContain('stateFilters.failed');
    });

    it('should initialize all state filters to true (checked by default)', () => {
      // Match the stateFilters object definition
      const stateFiltersMatch = htmlContent.match(/stateFilters:\s*\{[^}]+\}/);
      expect(stateFiltersMatch).not.toBeNull();

      const stateFiltersStr = stateFiltersMatch![0];
      expect(stateFiltersStr).toContain('draft: true');
      expect(stateFiltersStr).toContain('approved: true');
      expect(stateFiltersStr).toContain('in_progress: true');
      expect(stateFiltersStr).toContain('passed: true');
      expect(stateFiltersStr).toContain('failed: true');
    });
  });

  describe('localStorage persistence', () => {
    it('should have localStorage save function', () => {
      expect(htmlContent).toContain('localStorage.setItem');
      expect(htmlContent).toContain('contractor_stateFilters');
    });

    it('should have localStorage load function', () => {
      expect(htmlContent).toContain('localStorage.getItem');
    });

    it('should call loadStateFilters in init', () => {
      expect(htmlContent).toContain('loadStateFilters');
      // Verify it's called in init
      const initMatch = htmlContent.match(
        /async\s+init\s*\(\s*\)\s*\{[\s\S]*?loadStateFilters/
      );
      expect(initMatch).not.toBeNull();
    });

    it('should call saveStateFilters when toggling filters', () => {
      expect(htmlContent).toContain('saveStateFilters');
      // Check that toggleStateFilter calls saveStateFilters
      const toggleMatch = htmlContent.match(
        /toggleStateFilter[\s\S]*?saveStateFilters/
      );
      expect(toggleMatch).not.toBeNull();
    });
  });

  describe('UI checkboxes', () => {
    it('should have checkboxes for each state', () => {
      expect(htmlContent).toContain('filter-draft');
      expect(htmlContent).toContain('filter-approved');
      expect(htmlContent).toContain('filter-in_progress');
      expect(htmlContent).toContain('filter-passed');
      expect(htmlContent).toContain('filter-failed');
    });

    it('should have input checkboxes with proper bindings', () => {
      // Check for checkbox inputs
      expect(htmlContent).toMatch(/type="checkbox"[^>]*id="filter-draft"/);
      expect(htmlContent).toMatch(/type="checkbox"[^>]*id="filter-approved"/);
      expect(htmlContent).toMatch(
        /type="checkbox"[^>]*id="filter-in_progress"/
      );
      expect(htmlContent).toMatch(/type="checkbox"[^>]*id="filter-passed"/);
      expect(htmlContent).toMatch(/type="checkbox"[^>]*id="filter-failed"/);
    });

    it('should have labels with colored badges', () => {
      expect(htmlContent).toContain('state-filter-badge-draft');
      expect(htmlContent).toContain('state-filter-badge-approved');
      expect(htmlContent).toContain('state-filter-badge-in_progress');
      expect(htmlContent).toContain('state-filter-badge-passed');
      expect(htmlContent).toContain('state-filter-badge-failed');
    });

    it('should show state counts', () => {
      expect(htmlContent).toContain('stateCountsAll.draft');
      expect(htmlContent).toContain('stateCountsAll.approved');
      expect(htmlContent).toContain('stateCountsAll.in_progress');
      expect(htmlContent).toContain('stateCountsAll.passed');
      expect(htmlContent).toContain('stateCountsAll.failed');
    });
  });

  describe('Select All / Clear All buttons', () => {
    it('should have Select All button', () => {
      expect(htmlContent).toContain('selectAllStates');
      expect(htmlContent).toMatch(/Select All/);
    });

    it('should have Clear All button', () => {
      expect(htmlContent).toContain('clearAllStates');
      expect(htmlContent).toMatch(/Clear All/);
    });

    it('should have selectAllStates function that sets all to true', () => {
      const selectAllMatch = htmlContent.match(
        /selectAllStates\s*\(\s*\)[\s\S]*?\{[\s\S]*?=\s*true/
      );
      expect(selectAllMatch).not.toBeNull();
    });

    it('should have clearAllStates function that sets all to false', () => {
      const clearAllMatch = htmlContent.match(
        /clearAllStates\s*\(\s*\)[\s\S]*?\{[\s\S]*?=\s*false/
      );
      expect(clearAllMatch).not.toBeNull();
    });
  });

  describe('filteredTasks computed property', () => {
    it('should filter tasks by state using stateFilters', () => {
      // Check that filteredTasks uses stateFilters
      const filteredTasksMatch = htmlContent.match(
        /get\s+filteredTasks[\s\S]*?stateFilters/
      );
      expect(filteredTasksMatch).not.toBeNull();
    });

    it('should combine project filter with state filter', () => {
      // Check that filteredTasks handles both projectId and state
      const filteredTasksMatch = htmlContent.match(
        /get\s+filteredTasks[\s\S]*?selectedProjectId[\s\S]*?stateFilters/
      );
      expect(filteredTasksMatch).not.toBeNull();
    });
  });

  describe('empty state handling', () => {
    it('should have anyStateSelected computed property', () => {
      expect(htmlContent).toContain('anyStateSelected');
    });

    it('should show different empty state when no states selected', () => {
      expect(htmlContent).toContain('No states selected');
    });
  });

  describe('CSS styling', () => {
    it('should have state-filter CSS class', () => {
      expect(htmlContent).toContain('.state-filter');
    });

    it('should have state-filter-badge CSS classes for all states', () => {
      expect(htmlContent).toContain('.state-filter-badge-draft');
      expect(htmlContent).toContain('.state-filter-badge-approved');
      expect(htmlContent).toContain('.state-filter-badge-in_progress');
      expect(htmlContent).toContain('.state-filter-badge-passed');
      expect(htmlContent).toContain('.state-filter-badge-failed');
    });
  });
});
