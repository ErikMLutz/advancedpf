// Prepare the charts for printing, then put them back for the screen.

window.addEventListener('beforeprint', () => {
    if (typeof Chart !== 'undefined') {
        // Recreate asset allocation chart in print mode (all labels visible)
        if (window._assetAllocationArgs) {
            const { canvasId, data, classified } = window._assetAllocationArgs;
            createAssetAllocationChart(canvasId, data, classified, true);
        }
        // Render positions "all" view so all five charts are present regardless
        // of which tab is active — must happen before stop()/update() below.
        // Alpine's x-show keeps positions-all-view as display:none until we
        // force it visible; Chart.js needs real dimensions to render.
        if (window._positionsArgs) {
            const allView = document.querySelector('.positions-all-view');
            if (allView) {
                allView.style.display = 'block';
                void allView.offsetHeight; // force reflow so canvases get dimensions
            }
            const { data, classified, positionInfo, underlyingData, sectorData } = window._positionsArgs;
            createPositionsChart(data, classified, positionInfo, underlyingData, sectorData, 'all');
        }
        Object.values(Chart.instances).forEach(chart => {
            // stop() cancels the in-flight requestAnimationFrame so it can't
            // overdraw the canvas after we render. update('none') then draws
            // the final state synchronously.
            chart.stop();
            chart.update('none');
        });
    }
});
window.addEventListener('afterprint', () => {
    if (typeof Chart !== 'undefined') {
        // Restore asset allocation chart to screen mode (threshold-based labels)
        if (window._assetAllocationArgs) {
            const { canvasId, data, classified } = window._assetAllocationArgs;
            createAssetAllocationChart(canvasId, data, classified, false);
        }
        // Restore positions to the active tab view and hand display back to Alpine
        if (window._positionsArgs) {
            const { data, classified, positionInfo, underlyingData, sectorData, view } = window._positionsArgs;
            const allView = document.querySelector('.positions-all-view');
            if (allView) allView.style.display = view === 'all' ? '' : 'none';
            createPositionsChart(data, classified, positionInfo, underlyingData, sectorData, view);
        }
        Object.values(Chart.instances).forEach(chart => chart.resize());
    }
});
